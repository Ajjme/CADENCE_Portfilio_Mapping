"""Schema-safe, lazy access to immutable Alternative Analysis outputs."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import duckdb
import numpy as np
import pandas as pd
import streamlit as st

from cadence.economics import run_hazard, run_results
from cadence.economics.run_export import build_run_workbook, portfolio_summary  # noqa: F401
# Shared with the FastAPI backend. Imported here too so the pages and tests can keep using these names.
from cadence.economics.run_results import (  # noqa: F401
    METRICS,
    PORTFOLIO_OPTION,
    SUMMARY_COLUMNS,
    SUPPORTED_SCHEMAS,
    cost_allocations,
)
from cadence.ui.charts import MATERIAL_NAMES
from cadence.ui.paths import ALTERNATIVE_RESULTS_ROOT, FRAGILITY_ROOT

MAP_REGIONS = {"ZIP / ZCTA": "zip_code", "County": "county_fips", "State": "state_code"}
MAP_METRICS = {
    "cumulative_avoided_damage_usd": "Cumulative avoided damage",
    "net_present_value_usd": "Final NPV",
}


@st.cache_resource
def duckdb_connection() -> duckdb.DuckDBPyConnection:
    """Return the process-local analytical connection."""
    return duckdb.connect(database=":memory:")


def discover_runs(results_root: str) -> list[dict[str, Any]]:
    """Return valid metadata records without choosing a newest run."""
    root = Path(results_root).resolve()
    runs = []
    for metadata_path in root.glob("schema_version=*/run_id=*/run_metadata.json"):
        try:
            metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        runs.append(
            {
                "run_id": metadata.get("run_id"),
                "schema_version": metadata.get("schema_version"),
                "run_timestamp": metadata.get("run_timestamp"),
                "asset_count": metadata.get("asset_count"),
                "run_root": str(metadata_path.parent.resolve()),
            }
        )
    return sorted(runs, key=lambda row: str(row.get("run_timestamp") or ""), reverse=True)


@st.cache_data(show_spinner=False)
def load_run_metadata(run_root: str) -> dict[str, Any]:
    """Validate run identity, schema, location, and required artifacts."""
    return run_results.check_run_metadata(Path(run_root), ALTERNATIVE_RESULTS_ROOT)


@st.cache_data(show_spinner=False)
def load_summary(run_root: str) -> pd.DataFrame:
    """Read the compact per-asset alternative summary."""
    load_run_metadata(run_root)
    return run_results.read_summary(Path(run_root), duckdb_connection())


@st.cache_data(show_spinner=False)
def load_asset_series(run_root: str, asset_id: str, metric: str) -> pd.DataFrame:
    """Load one metric and event state for one selected asset."""
    _validate_metric(metric)
    metadata = load_run_metadata(run_root)
    return run_results.read_asset_series(Path(run_root), metadata, asset_id, metric, duckdb_connection())


@st.cache_data(show_spinner=False)
def load_portfolio_series(run_root: str, metric: str) -> pd.DataFrame:
    """Sum a dollar metric only where every portfolio asset has a value."""
    _validate_metric(metric)
    metadata = load_run_metadata(run_root)
    return run_results.read_portfolio_series(Path(run_root), metadata, metric, duckdb_connection())


@st.cache_data(show_spinner=False)
def load_year_cost_rows(run_root: str, year: int, asset_id: str) -> pd.DataFrame:
    """Read effective scenario costs and source price shares for a selected year."""
    metadata = load_run_metadata(run_root)
    return run_results.read_year_cost_rows(Path(run_root), metadata, year, asset_id, duckdb_connection())


@st.cache_data(show_spinner=False)
def load_current_materials(run_root: str) -> pd.DataFrame:
    """Return each asset's installed official material."""
    metadata = load_run_metadata(run_root)
    path = _annual_pattern(Path(run_root), metadata)
    return duckdb_connection().execute(
        f"""
        SELECT DISTINCT asset_id, official_current_material_id
        FROM read_parquet('{path}', hive_partitioning=true)
        ORDER BY asset_id
        """
    ).fetchdf()


@st.cache_data(show_spinner=False)
def load_wind_return_periods(
    run_root: str, asset_id: str, year: int | None = None
) -> pd.DataFrame:
    """Read the matched grid's mph gusts from the selected run."""
    metadata = load_run_metadata(run_root)
    return run_hazard.read_wind_return_periods(Path(run_root), metadata, asset_id, year, duckdb_connection())


def load_fragility_results(run_root: str, asset_id: str, year: int) -> pd.DataFrame:
    """Expose the selected run's effective curves, never unverified current sources."""
    metadata = load_run_metadata(run_root)
    return run_hazard.read_fragility_curves(
        Path(run_root), metadata, asset_id, year, duckdb_connection(), FRAGILITY_ROOT,
        load_snapshot=_load_saved_fragility_curves,
        load_reference=_load_verified_reference_curves,
    )


@st.cache_data(show_spinner=False)
def _load_saved_fragility_curves(path: str, checksum: str) -> pd.DataFrame:
    return run_hazard.read_saved_fragility_curves(path, checksum)


@st.cache_data(show_spinner=False)
def _load_verified_reference_curves(
    root: str, keys: pd.DataFrame, source_identity: str,
) -> pd.DataFrame:
    return run_hazard.read_reference_fragility_curves(root, keys, source_identity)


@st.cache_data(show_spinner=False, ttl=86400)
def load_map_geography(run_root: str) -> pd.DataFrame:
    """Read geography from the selected immutable run, independent of session state."""
    metadata = load_run_metadata(run_root)
    root = Path(run_root).resolve()
    expected = root / "annual_scenario_damage"
    if Path(str(metadata.get("annual_damage_path", ""))).resolve() != expected:
        raise ValueError("annual damage path does not match the selected run")
    partition = expected / f"year={int(metadata['run_config']['start_year'])}"
    if not list(partition.glob("*.parquet")):
        raise ValueError("saved run geography is unavailable")
    path = _sql_path(partition / "*.parquet")
    columns = ["asset_id", "latitude", "longitude", *MAP_REGIONS.values()]
    available = duckdb_connection().execute(f"DESCRIBE SELECT * FROM read_parquet('{path}')").fetchdf()
    if not set(columns).issubset(available["column_name"]):
        raise ValueError("this older run does not contain saved map geography; run the portfolio again")
    rows = duckdb_connection().execute(
        f"SELECT DISTINCT {', '.join(columns)} FROM read_parquet('{path}') ORDER BY asset_id"
    ).fetchdf()
    if len(rows) != int(metadata["asset_count"]) or rows["asset_id"].duplicated().any():
        raise ValueError("saved geography is missing or inconsistent for an asset")
    if (not np.isfinite(rows[["latitude", "longitude"]].to_numpy(dtype=float)).all()
            or not rows["latitude"].between(-90, 90).all()
            or not rows["longitude"].between(-180, 180).all()):
        raise ValueError("saved map coordinates are invalid")
    return rows


def map_outcomes(summary: pd.DataFrame, geography: pd.DataFrame, metric: str, scenario: str) -> pd.DataFrame:
    """Select independent best replacement outcomes with deterministic ties."""
    alternatives = ("NEW_ASPHALT", "NEW_METAL", "NEW_TILE")
    if metric not in MAP_METRICS or scenario not in ("BEST", *alternatives):
        raise ValueError("unsupported map selection")
    if set(summary["asset_id"]) != set(geography["asset_id"]):
        raise ValueError("map geography does not match the selected result assets")
    rows = summary.loc[summary["scenario_id"].isin(alternatives)].copy()
    if rows.duplicated(["asset_id", "scenario_id"]).any():
        raise ValueError("duplicate map outcome rows")
    rows[list(MAP_METRICS)] = rows[list(MAP_METRICS)].replace([np.inf, -np.inf], np.nan)
    if scenario == "BEST":
        complete = rows.groupby("asset_id")[metric].count().eq(len(alternatives))
        rows = rows.sort_values(["asset_id", metric, "scenario_id"], ascending=[True, False, True], na_position="last")
        rows = rows.drop_duplicates("asset_id").copy()
        incomplete = ~rows["asset_id"].map(complete).fillna(False)
        rows.loc[incomplete, list(MAP_METRICS)] = np.nan
        rows.loc[incomplete, "scenario_id"] = "Unavailable"
    else:
        rows = rows.loc[rows["scenario_id"] == scenario]
    return geography.merge(rows, on="asset_id", how="left", validate="1:1")


def regional_map_outcomes(rows: pd.DataFrame, metric: str, region: str, average: bool) -> pd.DataFrame:
    """Aggregate only complete selected outcomes within each geographic region."""
    if metric not in MAP_METRICS or region not in MAP_REGIONS:
        raise ValueError("unsupported regional map selection")
    field = MAP_REGIONS[region]
    grouped = rows.groupby(field, dropna=True)
    result = grouped.agg(asset_count=("asset_id", "size"), valid_count=(metric, "count"))
    result["missing_count"] = result["asset_count"] - result.pop("valid_count")
    result["value"] = grouped[metric].mean() if average else grouped[metric].sum(min_count=1)
    result.loc[result["missing_count"] > 0, "value"] = np.nan
    result["replacement_mix"] = grouped["scenario_id"].agg(
        lambda values: ", ".join(f"{name}: {count}" for name, count in values.fillna("Unavailable").value_counts().items())
    )
    return result.reset_index()


def asset_options(asset_ids: list[str]) -> list[str]:
    """Return dropdown options with the portfolio first."""
    return [PORTFOLIO_OPTION, *sorted(asset_ids)]


def material_mix_label(materials: pd.DataFrame) -> str:
    """Summarize installed roof counts by material in canonical order."""
    counts = (
        materials.drop_duplicates("asset_id")["official_current_material_id"]
        .astype(str)
        .value_counts()
    )
    order = [*MATERIAL_NAMES, *sorted(set(counts.index) - set(MATERIAL_NAMES))]
    parts = [
        f"{MATERIAL_NAMES.get(material_id, material_id)} {int(counts[material_id]):,}"
        for material_id in order
        if material_id in counts
    ]
    return " · ".join(["Installed roofs", *parts])


@st.cache_data(show_spinner="Preparing the Excel file...")
def export_run_workbook(run_root: str) -> bytes:
    """The run as one Excel file, after the same checks the results page runs."""
    load_run_metadata(run_root)
    return build_run_workbook(Path(run_root))


def _annual_pattern(root: Path, metadata: dict[str, Any]) -> str:
    return run_results.annual_pattern(root, metadata)


def _validate_metric(metric: str) -> None:
    run_results.validate_metric(metric)


def _sql_path(path: Path) -> str:
    return run_results.sql_path(path)
