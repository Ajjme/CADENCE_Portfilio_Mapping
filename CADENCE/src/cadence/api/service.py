"""What each API endpoint does, in plain Python.

main.py only turns web requests into calls to these functions and their results
into responses, so this file is where to look to change how the backend works.
Everything here reuses the code the Streamlit app runs: the same workbook checks,
the same pipeline, and the same run reads (cadence.economics.run_results).
"""

from __future__ import annotations

import hashlib
import io
import json
import os
import re
import threading
import uuid
from pathlib import Path
from typing import Any, BinaryIO, Optional

import duckdb
import pandas as pd

from cadence.api.schemas import (
    AssetWind,
    CostAllocations,
    CurvePoint,
    FragilityCurve,
    FragilityCurves,
    MapAsset,
    MapRegionValue,
    MarketStudy,
    OpportunityMap,
    Portfolio,
    RunInfo,
    RunRequest,
    RunSettings,
    RunSummary,
    Series,
    SettingsChoices,
    WindGust,
    WindReturnPeriods,
)
from cadence.economics import run_hazard, run_map, run_results
from cadence.economics.contracts import END_YEAR, START_YEAR, CostStream, EconomicsRunConfig
from cadence.economics.market_pipeline import (
    POLICY_ID as MARKET_POLICY_ID,
    SCHEMA_VERSION as MARKET_SCHEMA_VERSION,
    STUDY_ROOT,
    run_market_study,
    study_identity,
    study_path,
    verify_artifacts,
)
from cadence.economics.market_study import COMPONENTS as MARKET_COST_COLUMNS
from cadence.economics.run_export import build_run_workbook, portfolio_summary
from cadence.reference_data.precomputed import ZIP_BOUNDARIES_MAP_FILE, precomputed_file
from cadence.ui.paths import (
    ALTERNATIVE_RESULTS_ROOT,
    CADENCE_ROOT,
    CLIMATE_ZONES,
    DATA_ROOT,
    DEFAULT_WORKBOOK,
    FRAGILITY_ROOT,
    ZCTA_SHAPES,
)
from cadence.ui.pipeline import load_economics_config, run_portfolio_analysis
from cadence.ui.workbooks import materialize_filtered_workbook, save_uploaded_workbook, validate_portfolio
from cadence.vulnerability.expected_damage import RETURN_PERIODS

DEFAULT_WORKBOOK_ID = "default"
# Uploaded workbooks and each run's working files. Like the Streamlit app's
# session folder, nothing here is kept on purpose - most hosts wipe it on restart.
API_WORK_ROOT = CADENCE_ROOT / "cadence_datalake" / "api"
UPLOAD_ROOT = API_WORK_ROOT / "uploads"
MAX_UPLOAD_BYTES = 25 * 1024 * 1024
SCGHG_RATES = [1.5, 2.0, 2.5]
OPTIONAL_COST_STREAMS = (CostStream.DISPOSAL, CostStream.CARBON)
ALWAYS_ON_COST_STREAMS = (CostStream.MATERIAL, CostStream.LABOR)
# Run IDs are short hex strings. Checking the shape keeps a request from reaching other folders.
RUN_ID_PATTERN = re.compile(r"[A-Za-z0-9_-]{1,64}")
WORKBOOK_ID_PATTERN = re.compile(r"[0-9a-f]{64}")
# The map's region choices, and the Streamlit map's names for them.
MAP_REGION_NAMES = {"zip": "ZIP / ZCTA", "county": "County", "state": "State"}
DEFAULT_ORIGINS = "http://localhost:5173,http://127.0.0.1:5173"
NO_STUDY_INPUTS = (
    "The Market Study needs the asset inputs saved when this run was started from the "
    "Asset Portfolio page. Run the portfolio there again to use it."
)

# One analysis at a time. A run reads and writes shared result folders and uses
# most of a small server's memory, so a second request waits for the first.
_run_lock = threading.Lock()


class NotFoundError(LookupError):
    """The run, asset, or workbook a request asked for doesn't exist. Sent back as a 404."""


class UploadTooLargeError(ValueError):
    """Sent back as a 413."""


def allowed_origins() -> list[str]:
    """Web addresses allowed to call the API from a browser.

    Defaults to the Vite dev server. Set CADENCE_API_ORIGINS (comma-separated) to replace the list.
    """
    configured = os.environ.get("CADENCE_API_ORIGINS", DEFAULT_ORIGINS)
    return [origin.strip() for origin in configured.split(",") if origin.strip()]


# Settings


def default_settings() -> SettingsChoices:
    config = load_economics_config()
    enabled = set(config.enabled_cost_streams)
    return SettingsChoices(
        start_year=config.start_year,
        end_year=config.end_year,
        real_discount_rate=config.real_discount_rate,
        scghg_discount_rate=config.scghg_discount_rate,
        demand_surge=config.demand_surge,
        cost_streams=[stream.value for stream in OPTIONAL_COST_STREAMS if stream in enabled],
        first_year=START_YEAR,
        last_year=END_YEAR,
        scghg_discount_rate_options=SCGHG_RATES,
        optional_cost_streams=[stream.value for stream in OPTIONAL_COST_STREAMS],
        metrics=dict(run_results.METRICS),
    )


def configure_run(settings: RunSettings) -> EconomicsRunConfig:
    """The repository's economics config with the user's choices on top, the same way the Streamlit page builds it."""
    values = load_economics_config().model_dump(mode="json")
    values.update(settings.model_dump(exclude_none=True, exclude={"cost_streams"}))
    if settings.cost_streams is not None:
        streams = {stream.value for stream in ALWAYS_ON_COST_STREAMS} | set(settings.cost_streams)
        values["enabled_cost_streams"] = sorted(streams)
    return EconomicsRunConfig.model_validate(values)


# Portfolio workbooks


def save_workbook(upload: BinaryIO, file_name: Optional[str]) -> str:
    """Save an uploaded workbook under its checksum and return that as its ID."""
    if not (file_name or "").lower().endswith(".xlsx"):
        raise ValueError("upload an Excel workbook (.xlsx)")
    payload = upload.read(MAX_UPLOAD_BYTES + 1)
    if len(payload) > MAX_UPLOAD_BYTES:
        raise UploadTooLargeError(f"workbook is larger than {MAX_UPLOAD_BYTES // (1024 * 1024)} MB")
    workbook_id = hashlib.sha256(payload).hexdigest()
    path = UPLOAD_ROOT / f"{workbook_id}.xlsx"
    if not path.exists():
        save_uploaded_workbook(io.BytesIO(payload), path)
    return workbook_id


def workbook_path(workbook_id: str) -> Path:
    if workbook_id == DEFAULT_WORKBOOK_ID:
        return DEFAULT_WORKBOOK
    if not WORKBOOK_ID_PATTERN.fullmatch(workbook_id):
        raise NotFoundError(f"no workbook with ID {workbook_id!r}")
    path = UPLOAD_ROOT / f"{workbook_id}.xlsx"
    if not path.is_file():
        raise NotFoundError(f"no workbook with ID {workbook_id!r} - upload it again")
    return path


def portfolio(workbook_id: str, file_name: Optional[str] = None) -> Portfolio:
    """Check a workbook the same way the Streamlit Asset Portfolio page does and return its assets."""
    path = workbook_path(workbook_id)
    assets = validate_portfolio(path).display.to_pandas()
    return Portfolio(
        workbook_id=workbook_id,
        file_name=file_name or path.name,
        asset_count=len(assets),
        assets=records(assets),
    )


# Runs


def start_run(request: RunRequest) -> RunInfo:
    """Run the full analysis (assets, damage, alternatives, insurance) and return the new run."""
    source = workbook_path(request.workbook_id)
    config = configure_run(request.settings)
    work_root = API_WORK_ROOT / "analyses" / uuid.uuid4().hex
    workbook = source
    if request.asset_ids is not None:
        workbook = materialize_filtered_workbook(source, work_root / "selected_assets.xlsx", request.asset_ids)
    with _run_lock:
        result = run_portfolio_analysis(workbook, work_root, config=config)
    _save_study_inputs(result)
    _run_root, metadata = find_run(result["run_id"])
    return run_info(metadata)


def find_run(run_id: str) -> tuple[Path, dict[str, Any]]:
    """The run's folder and checked metadata."""
    if not RUN_ID_PATTERN.fullmatch(run_id):
        raise NotFoundError(f"no run with ID {run_id!r}")
    matches = sorted(ALTERNATIVE_RESULTS_ROOT.glob(f"schema_version=*/run_id={run_id}"))
    if not matches:
        raise NotFoundError(f"no run with ID {run_id!r}")
    if len(matches) > 1:
        raise ValueError(f"more than one saved run has the ID {run_id!r}")
    return matches[0], run_results.check_run_metadata(matches[0], ALTERNATIVE_RESULTS_ROOT)


def run_info(metadata: dict[str, Any]) -> RunInfo:
    config = metadata.get("run_config") or {}
    return RunInfo(
        run_id=metadata["run_id"],
        schema_version=metadata["schema_version"],
        run_timestamp=metadata.get("run_timestamp"),
        asset_count=metadata["asset_count"],
        start_year=config["start_year"],
        end_year=config["end_year"],
        real_discount_rate=config.get("real_discount_rate"),
        scghg_discount_rate=config.get("scghg_discount_rate"),
        demand_surge=config.get("demand_surge"),
        enabled_cost_streams=sorted(config.get("enabled_cost_streams") or []),
        dollar_basis=metadata.get("dollar_basis"),
        market_study_ready=_study_inputs_path(metadata["run_id"]).is_file(),
    )


def run_summary(run_id: str, connection: duckdb.DuckDBPyConnection) -> RunSummary:
    """Final results by asset and replacement option, plus portfolio totals (NPV and the rest)."""
    run_root, _metadata = find_run(run_id)
    summary = run_results.read_summary(run_root, connection)
    return RunSummary(
        run_id=run_id,
        portfolio=records(portfolio_summary(summary)),
        assets=records(summary),
    )


def run_series(
    run_id: str, metric: str, asset_id: Optional[str], connection: duckdb.DuckDBPyConnection
) -> Series:
    """One yearly result for each replacement option, for one asset or the whole portfolio."""
    run_results.validate_metric(metric)
    run_root, metadata = find_run(run_id)
    if asset_id is None:
        rows = run_results.read_portfolio_series(run_root, metadata, metric, connection)
        installations = rows["installation_event_count"]
        replacements = rows["replacement_event_count"]
    else:
        rows = run_results.read_asset_series(run_root, metadata, asset_id, metric, connection)
        if rows.empty:
            raise NotFoundError(f"asset {asset_id!r} is not in run {run_id}")
        installations = rows["installation_event"].fillna(False).astype(int)
        replacements = rows["burnout_replacement_event"].fillna(False).astype(int)
    points = pd.DataFrame({
        "year": rows["year"],
        "scenario_id": rows["scenario_id"],
        "value": rows["metric_value"],
        "installation_events": installations,
        "replacement_events": replacements,
    })
    return Series(
        run_id=run_id,
        asset_id=asset_id,
        metric=metric,
        label=run_results.METRICS[metric],
        points=records(points),
    )


def run_cost_allocations(
    run_id: str, year: int, asset_id: Optional[str], connection: duckdb.DuckDBPyConnection
) -> CostAllocations:
    """One year's costs for each replacement option, split into material, labor, repair, and the rest."""
    run_root, metadata = find_run(run_id)
    portfolio_wide = asset_id is None
    rows = run_results.read_year_cost_rows(
        run_root, metadata, year, run_results.PORTFOLIO_OPTION if portfolio_wide else asset_id, connection
    )
    allocations = run_results.cost_allocations(rows, metadata, portfolio_wide)
    columns = ["scenario_id", *run_results.COST_COMPONENTS, "total_usd", "allocation_estimated"]
    return CostAllocations(
        run_id=run_id,
        asset_id=asset_id,
        year=year,
        labels=dict(run_results.COST_COMPONENTS),
        rows=records(allocations[columns]),
    )


def run_wind_return_periods(
    run_id: str, year: Optional[int], asset_id: Optional[str], connection: duckdb.DuckDBPyConnection
) -> WindReturnPeriods:
    """Each asset's gusts at every return period, for the baseline (year=None) or one modeled year."""
    run_root, metadata = find_run(run_id)
    _require_asset(run_id, run_root, asset_id, connection)
    rows = run_hazard.read_wind_return_periods(
        run_root, metadata, run_results.PORTFOLIO_OPTION if asset_id is None else asset_id, year, connection
    )
    assets = [
        AssetWind(
            asset_id=str(row["asset_id"]),
            wind_grid_id=int(row["wind_grid_id"]),
            gusts=[
                WindGust(return_period=period, gust_mph=float(row[f"rp_{period}"]))
                for period in RETURN_PERIODS
            ],
        )
        for row in rows.to_dict("records")
    ]
    return WindReturnPeriods(
        run_id=run_id, asset_id=asset_id, year=year, return_periods=list(RETURN_PERIODS), assets=assets
    )


def run_fragility_curves(
    run_id: str, year: int, asset_id: Optional[str], connection: duckdb.DuckDBPyConnection
) -> FragilityCurves:
    """The roof fragility curve every asset used for each replacement option in one year."""
    run_root, metadata = find_run(run_id)
    _require_asset(run_id, run_root, asset_id, connection)
    rows = run_hazard.read_fragility_curves(
        run_root, metadata, run_results.PORTFOLIO_OPTION if asset_id is None else asset_id,
        year, connection, FRAGILITY_ROOT,
    )
    curves = []
    for (asset, scenario), points in rows.groupby(["asset_id", "scenario_id"], sort=True):
        first = points.iloc[0]
        curves.append(FragilityCurve(
            asset_id=str(asset),
            scenario_id=str(scenario),
            scenario_material_id=str(first["scenario_material_id"]),
            roof_age_years=int(first["roof_age_years"]),
            lookup_roof_age=int(first["lookup_roof_age"]),
            age_capped=bool(first["age_capped"]),
            installation_event=bool(first["installation_event"]),
            burnout_replacement_event=bool(first["burnout_replacement_event"]),
            climate_zone=str(first["climate_zone"]),
            terrain_id=int(first["terrain_id"]),
            terrain_label=str(first["terrain_label"]),
            fragility_proxy_id=str(first["fragility_proxy_id"]),
            source_curve_count=int(points["source_curve_count"].max()),
            points=[
                CurvePoint(wind_speed_mph=float(speed), building_loss_ratio=float(loss))
                for speed, loss in zip(points["wind_speed_mph"], points["building_loss_ratio"])
            ],
        ))
    return FragilityCurves(
        run_id=run_id,
        asset_id=asset_id,
        year=year,
        curve_provenance=str(rows["curve_provenance"].iloc[0]),
        curves=curves,
    )


def _require_asset(
    run_id: str, run_root: Path, asset_id: Optional[str], connection: duckdb.DuckDBPyConnection
) -> None:
    """404 for an asset the run doesn't have, the same as the series endpoint."""
    if asset_id is not None and asset_id not in set(run_results.read_summary(run_root, connection)["asset_id"]):
        raise NotFoundError(f"asset {asset_id!r} is not in run {run_id}")


def opportunity_map(
    run_id: str,
    metric: str,
    scenario: str,
    region: str,
    average: bool,
    connection: duckdb.DuckDBPyConnection,
) -> OpportunityMap:
    """Each asset's location and result for one replacement option, grouped by region if asked.

    The same map as the Streamlit opportunity maps: scenario BEST shows each
    asset's highest-scoring replacement, and a region's value is null when any
    of its assets is missing one.
    """
    run_root, metadata = find_run(run_id)
    summary = run_results.read_summary(run_root, connection)
    geography = run_map.read_map_geography(run_root, metadata, connection)
    rows = run_map.map_outcomes(summary, geography, metric, scenario)
    for field in run_map.MAP_REGIONS.values():
        rows[field] = rows[field].map(lambda code: None if pd.isna(code) else str(code))
    assets = rows[["asset_id", "latitude", "longitude", *run_map.MAP_REGIONS.values(), "scenario_id"]].copy()
    assets["value"] = rows[metric]
    for column in run_map.MAP_METRICS:
        assets[column] = rows[column]

    regions: list[MapRegionValue] = []
    boundaries = None
    unassigned = 0
    if region != "asset":
        name = MAP_REGION_NAMES[region]
        field = run_map.MAP_REGIONS[name]
        unassigned = int(rows[field].isna().sum())
        grouped = run_map.regional_map_outcomes(rows, metric, name, average)
        grouped = grouped.rename(columns={field: "region_id"})
        grouped["region_id"] = grouped["region_id"].astype(str)
        regions = [MapRegionValue(**row) for row in records(grouped)]
        identifiers = tuple(grouped["region_id"])
        if identifiers:
            shapes = run_map.read_map_boundaries(
                name, identifiers, ZCTA_SHAPES, precomputed_file(DATA_ROOT, ZIP_BOUNDARIES_MAP_FILE), CLIMATE_ZONES,
            )
            boundaries = json.loads(shapes.to_json(drop_id=True))
        else:
            boundaries = {"type": "FeatureCollection", "features": []}
    return OpportunityMap(
        run_id=run_id,
        metric=metric,
        label=run_map.MAP_METRICS[metric],
        scenario=scenario,
        region=region,
        average=average,
        assets=[MapAsset(**row) for row in records(assets)],
        regions=regions,
        unassigned_count=unassigned,
        boundaries=boundaries,
    )


def run_workbook(run_id: str) -> tuple[bytes, str]:
    """The run as one Excel file (same as the Streamlit download), and its file name."""
    run_root, metadata = find_run(run_id)
    return build_run_workbook(run_root), f"cadence_results_{metadata['run_id']}.xlsx"



# Market Study


def market_study(run_id: str, max_payback_years: Optional[int], calculate: bool) -> MarketStudy:
    """Run the Market Study for a run, or with calculate=False, open the one already saved for these settings.

    Uses the same study code as the Streamlit tab, so a study saved by either one is reused.
    """
    run_root, _metadata = find_run(run_id)
    inputs = _study_inputs(run_id, run_root)
    if calculate:
        with _run_lock:
            result = run_market_study(str(run_root), inputs, max_payback_years)
        study_root = Path(result["run_root"])
        newly_calculated = not result.get("cache_hit", False)
    else:
        study_root = study_path(study_identity(str(run_root), inputs, max_payback_years))
        if not (study_root / "run_metadata.json").is_file():
            raise NotFoundError("the Market Study hasn't been run with these settings yet")
        newly_calculated = False
    manifest, stock, costs = _read_study(study_root, run_root)
    config = manifest["run_config"]
    return MarketStudy(
        run_id=run_id,
        study_id=manifest["run_id"],
        max_payback_years=manifest.get("max_payback_years"),
        newly_calculated=newly_calculated,
        asset_count=manifest["asset_count"],
        last_verified_year=manifest["last_verified_year"],
        evaluation_end_year=manifest["evaluation_end_year"],
        real_discount_rate=config["real_discount_rate"],
        enabled_cost_streams=sorted(config.get("enabled_cost_streams") or []),
        tile_uses_metal_proxy=bool(manifest.get("temporary_tile_policy")),
        policy_id=manifest["policy_id"],
        cost_labels={column: run_results.COST_COMPONENTS[column] for column in MARKET_COST_COLUMNS},
        roof_share=records(stock[["year", "material_id", "asset_count", "share_percent"]]),
        costs=records(costs),
    )


def _study_inputs_path(run_id: str) -> Path:
    return API_WORK_ROOT / "run_inputs" / f"{run_id}.json"


def _save_study_inputs(result: dict[str, Any]) -> None:
    """Keep the run's asset files, which the Market Study reads (like Streamlit's session run state)."""
    keys = ("run_id", "run_root", "economics_ready_asset_path", "asset_damage_result_path")
    path = _study_inputs_path(result["run_id"])
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({key: result[key] for key in keys}, indent=2), encoding="utf-8")


def _study_inputs(run_id: str, run_root: Path) -> dict[str, Any]:
    path = _study_inputs_path(run_id)
    if not path.is_file():
        raise NotFoundError(NO_STUDY_INPUTS)
    inputs = json.loads(path.read_text(encoding="utf-8"))
    for key in ("economics_ready_asset_path", "asset_damage_result_path"):
        if not Path(str(inputs.get(key, ""))).is_file():
            raise NotFoundError(NO_STUDY_INPUTS)
    return {**inputs, "run_id": run_id, "run_root": str(Path(run_root).resolve())}


def _read_study(study_root: Path, run_root: Path) -> tuple[dict[str, Any], pd.DataFrame, pd.DataFrame]:
    """The study's saved roof counts and yearly costs, after the same checks the Streamlit tab runs."""
    root = Path(study_root).resolve()
    if not root.is_relative_to(STUDY_ROOT.resolve()):
        raise ValueError("the Market Study is outside the configured results folder")
    manifest = json.loads((root / "run_metadata.json").read_text(encoding="utf-8"))
    if (
        manifest.get("schema_version") != MARKET_SCHEMA_VERSION
        or manifest.get("policy_id") != MARKET_POLICY_ID
        or root.name != f"run_id={manifest.get('run_id')}"
        or manifest.get("parent_run_root") != str(Path(run_root).resolve())
    ):
        raise ValueError("the saved Market Study doesn't match this run")
    verify_artifacts(root, manifest)
    stock = pd.read_parquet(root / "annual_roof_share.parquet")
    costs = pd.read_parquet(root / "annual_portfolio_costs.parquet")
    if (stock.groupby("year")["asset_count"].sum() != manifest["asset_count"]).any():
        raise ValueError("the Market Study's roof counts don't match the run's assets")
    return manifest, stock.sort_values(["year", "material_id"]), costs.sort_values("year")


# Helpers


def records(frame: pd.DataFrame) -> list[dict[str, Any]]:
    """Rows as plain JSON values. Missing numbers become null and dates become ISO text."""
    return json.loads(frame.to_json(orient="records", date_format="iso") or "[]")
