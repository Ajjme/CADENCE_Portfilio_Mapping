"""Read one saved run's wind return periods and roof fragility curves.

Plain Python with no Streamlit in it, like run_results.py, so the Streamlit
results page (cadence.ui.results_data) and the FastAPI backend (cadence.api)
read these the same way. Every read checks the saved files against the run's
metadata and refuses anything that doesn't match, instead of showing it.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Callable

import duckdb
import numpy as np
import pandas as pd
import polars as pl

from cadence.economics.run_results import PORTFOLIO_OPTION, SCENARIOS, sql_path
from cadence.economics.temporary_policies import TEMPORARY_TILE_POLICY_ID
from cadence.reference_data.fragility import (
    CURVE_AGGREGATION_METHOD,
    CURVE_KEYS,
    FRAGILITY_MAPPING_VERSION,
    FRAGILITY_SNAPSHOT_VERSION,
    MATERIAL_PROXY_IDS,
    TERRAIN_LABELS,
    load_fragility_curves,
    validate_fragility_curves,
)
from cadence.reference_data.year1_damage import _fragility_identity
from cadence.ui.workbooks import sha256_file
from cadence.vulnerability.expected_damage import RETURN_PERIODS

# Where each fragility curve came from, as shown under the chart.
SNAPSHOT_PROVENANCE = "Saved curve snapshot"
LEGACY_PROVENANCE = "Identity-verified legacy reference"


def read_wind_return_periods(
    run_root: Path,
    metadata: dict[str, Any],
    asset_id: str,
    year: int | None,
    connection: duckdb.DuckDBPyConnection,
) -> pd.DataFrame:
    """Each asset's 3-second gusts (mph) at every return period, for one year or the baseline.

    year=None gives the baseline gusts. A modeled year gives that year's
    climate-scaled gusts. Returns asset_id, wind_grid_id, and one rp_<period>
    column per return period.
    """
    start_year = int(metadata["run_config"]["start_year"])
    end_year = int(metadata["run_config"]["end_year"])
    if year is not None and (year < start_year or year > end_year):
        raise ValueError(f"year {year} is outside the run's modeled years")
    root = Path(run_root).resolve()
    expected = (root / "annual_scenario_damage").resolve()
    if Path(str(metadata.get("annual_damage_path", ""))).resolve() != expected:
        raise ValueError("annual damage path in metadata does not match the run directory")
    partition = expected / f"year={start_year if year is None else year}"
    if not partition.is_dir() or not list(partition.glob("*.parquet")):
        raise ValueError(f"wind return-period results are missing for {year or 'baseline'}")
    prefix = "rp_" if year is None else "climate_scaled_rp_"
    gusts = [f"{prefix}{period}_3sec_gust" for period in RETURN_PERIODS]
    columns = ", ".join(["asset_id", "wind_grid_id", *gusts])
    where = "" if asset_id == PORTFOLIO_OPTION else "WHERE asset_id = ?"
    params = [] if asset_id == PORTFOLIO_OPTION else [asset_id]
    rows = connection.execute(
        f"SELECT DISTINCT {columns} FROM read_parquet('{sql_path(partition / '*.parquet')}') "
        f"{where} ORDER BY asset_id",
        params,
    ).fetchdf()
    expected_count = int(metadata["asset_count"]) if asset_id == PORTFOLIO_OPTION else 1
    if len(rows) != expected_count or rows["asset_id"].nunique() != expected_count:
        raise ValueError("wind return-period values are missing or inconsistent for an asset")
    values = rows[gusts].to_numpy(dtype=float)
    if rows["wind_grid_id"].isna().any() or not np.isfinite(values).all() or (values <= 0).any():
        raise ValueError("wind return-period values or matched grid IDs are invalid")
    return rows.rename(columns=dict(zip(gusts, (f"rp_{period}" for period in RETURN_PERIODS))))


def read_saved_fragility_curves(path: str, checksum: str) -> pd.DataFrame:
    """Read and check a run's saved curve snapshot. checksum only keys caches."""
    curves = pl.read_parquet(path)
    validate_fragility_curves(curves)
    return curves.to_pandas()


def read_reference_fragility_curves(
    root: str, keys: pd.DataFrame, source_identity: str,
) -> pd.DataFrame:
    """Read the reference curves for older runs saved without a snapshot. source_identity only keys caches."""
    return load_fragility_curves(Path(root), pl.from_pandas(keys)).to_pandas()


def read_fragility_curves(
    run_root: Path,
    metadata: dict[str, Any],
    asset_id: str,
    year: int,
    connection: duckdb.DuckDBPyConnection,
    fragility_root: Path,
    load_snapshot: Callable[[str, str], pd.DataFrame] = read_saved_fragility_curves,
    load_reference: Callable[[str, pd.DataFrame, str], pd.DataFrame] = read_reference_fragility_curves,
) -> pd.DataFrame:
    """The roof fragility curve each asset and replacement option used in one year.

    One row per curve point: wind_speed_mph and building_loss_ratio, plus the
    roof age, terrain, climate zone, and HAZUS proxy that picked the curve.
    Curves come from the run's saved snapshot when it has one. Older runs fall
    back to the reference curves, only if they still match what the run used.
    load_snapshot and load_reference let Streamlit cache those two reads.
    """
    start = int(metadata["run_config"]["start_year"])
    end = int(metadata["run_config"]["end_year"])
    if year < start or year > end:
        raise ValueError(f"year {year} is outside the run's modeled years")
    root = Path(run_root).resolve()
    common = ["asset_id", "year", "scenario_id", "scenario_material_id", "lookup_roof_age", "age_capped"]
    state_columns = [
        *common, "roof_age_years", "installation_event", "burnout_replacement_event",
        "temporary_tile_metal_proxy_applied",
    ]
    damage_columns = [
        *common, "climate_zone", "terrain_id", "fragility_proxy_id",
        "fragility_mapping_version", "curve_aggregation_method",
    ]
    frames = []
    where = "" if asset_id == PORTFOLIO_OPTION else "WHERE asset_id = ?"
    params = [] if asset_id == PORTFOLIO_OPTION else [asset_id]
    for artifact, key, columns in (
        ("annual_scenario_state", "annual_state_path", state_columns),
        ("annual_scenario_damage", "annual_damage_path", damage_columns),
    ):
        partition = fragility_partition(root, metadata, artifact, key, year)
        frames.append(connection.execute(
            f"SELECT {', '.join(columns)} FROM read_parquet('{sql_path(partition / '*.parquet')}') {where}",
            params,
        ).fetchdf())
    state, damage = frames
    identity = ["asset_id", "year", "scenario_id"]
    for frame in frames:
        if frame.empty or frame.isna().any().any() or frame.duplicated(identity).any():
            raise ValueError("fragility state/damage rows are missing, null, or duplicated")
    rows = state.merge(damage, on=common, how="outer", validate="one_to_one", indicator=True)
    if (rows["_merge"] != "both").any() or (rows["year"] != year).any():
        raise ValueError("fragility state and damage rows are inconsistent")
    rows = rows.drop(columns="_merge")
    summary_path = sql_path(root / "alternative_summary.parquet")
    run_assets = set(connection.execute(
        f"SELECT DISTINCT asset_id FROM read_parquet('{summary_path}')"
    ).fetchdf()["asset_id"])
    expected_assets = run_assets if asset_id == PORTFOLIO_OPTION else {asset_id}
    if not expected_assets.issubset(run_assets) or set(rows["asset_id"]) != expected_assets:
        raise ValueError("fragility results are missing for a selected asset")
    if any(set(group["scenario_id"]) != set(SCENARIOS) for _, group in rows.groupby("asset_id")):
        raise ValueError("fragility results require all four scenarios for every asset")
    if (
        not rows["scenario_material_id"].isin(MATERIAL_PROXY_IDS).all()
        or not rows["terrain_id"].isin(TERRAIN_LABELS).all()
        or not (rows["fragility_mapping_version"] == FRAGILITY_MAPPING_VERSION).all()
        or not (rows["curve_aggregation_method"] == CURVE_AGGREGATION_METHOD).all()
    ):
        raise ValueError("fragility results have unsupported mapping or terrain provenance")
    ages = rows["roof_age_years"].to_numpy(dtype=float)
    if (
        not np.isfinite(ages).all() or (ages < 0).any() or (ages != np.floor(ages)).any()
        or not np.array_equal(rows["lookup_roof_age"], np.clip(ages + 1, 1, 30))
        or not np.array_equal(rows["age_capped"], ages + 1 > 30)
    ):
        raise ValueError("fragility results have inconsistent chronological or lookup ages")
    tile = rows["scenario_id"] == "NEW_TILE"
    policy = metadata.get("temporary_tile_policy", {})
    if (
        policy.get("policy_id") != TEMPORARY_TILE_POLICY_ID
        or policy.get("lifecycle_and_vulnerability_source") != "NEW_METAL"
        or not np.array_equal(rows["temporary_tile_metal_proxy_applied"], tile)
    ):
        raise ValueError("fragility results have unsupported Tile proxy provenance")
    rows["source_material_id"] = rows["scenario_material_id"].where(~tile, "OFFICIAL_METAL")
    if not (rows["fragility_proxy_id"] == rows["source_material_id"].map(MATERIAL_PROXY_IDS)).all():
        raise ValueError("saved fragility proxy does not match the scenario's effective material")

    snapshot_fields = (
        "fragility_snapshot_version", "fragility_curves_path", "fragility_curves_checksum",
        "fragility_curve_point_count", "fragility_curve_key_count", "fragility_curve_aggregation_method",
    )
    if any(field in metadata for field in snapshot_fields):
        snapshot = root / "fragility_curves.parquet"
        if (
            metadata.get("fragility_snapshot_version") != FRAGILITY_SNAPSHOT_VERSION
            or metadata.get("fragility_curve_aggregation_method") != CURVE_AGGREGATION_METHOD
            or Path(str(metadata.get("fragility_curves_path", ""))).resolve() != snapshot
            or not snapshot.is_file()
        ):
            raise ValueError("declared fragility snapshot is missing or unsupported")
        checksum = sha256_file(snapshot)
        if checksum != metadata.get("fragility_curves_checksum"):
            raise ValueError("fragility snapshot checksum does not match the saved run")
        curves = load_snapshot(str(snapshot), checksum)
        if (
            len(curves) != metadata.get("fragility_curve_point_count")
            or len(curves[list(CURVE_KEYS)].drop_duplicates()) != metadata.get("fragility_curve_key_count")
        ):
            raise ValueError("fragility snapshot counts do not match the saved run")
        provenance = SNAPSHOT_PROVENANCE
    else:
        for modeled_year in range(start, end + 1):
            fragility_partition(root, metadata, "annual_scenario_damage", "annual_damage_path", modeled_year)
        pattern = sql_path(root / "annual_scenario_damage" / "year=*" / "*.parquet")
        partitions = connection.execute(
            f"SELECT DISTINCT climate_zone, lookup_roof_age FROM read_parquet('{pattern}', hive_partitioning=false)"
        ).pl()
        source_identity = _fragility_identity(partitions, fragility_root)
        if source_identity != metadata.get("fragility_identity"):
            raise ValueError("legacy fragility sources no longer match the saved run; rerun the analysis")
        keys = rows[list(CURVE_KEYS)].drop_duplicates().sort_values(list(CURVE_KEYS)).reset_index(drop=True)
        curves = load_reference(str(fragility_root), keys, source_identity)
        provenance = LEGACY_PROVENANCE

    keys = list(CURVE_KEYS)
    available = curves[keys].drop_duplicates()
    matched = rows.merge(available, on=keys, how="left", validate="many_to_one", indicator=True)
    if (matched["_merge"] != "both").any():
        raise ValueError("fragility snapshot is missing a required scenario curve")
    points = curves[[*keys, "wind_speed_mph", "building_loss_ratio", "source_curve_count"]]
    result = rows.merge(points, on=keys, how="inner", validate="many_to_many")
    result["terrain_label"] = result["terrain_id"].map(TERRAIN_LABELS)
    result["curve_provenance"] = provenance
    return result.sort_values(["asset_id", "scenario_id", "wind_speed_mph"]).reset_index(drop=True)


def fragility_partition(
    root: Path, metadata: dict[str, Any], artifact: str, metadata_key: str, year: int,
) -> Path:
    """The year=<year> folder of one saved artifact, after checking the metadata points at it."""
    expected = root / artifact
    if Path(str(metadata.get(metadata_key, ""))).resolve() != expected:
        raise ValueError(f"{artifact} path does not match the selected run")
    partition = expected / f"year={year}"
    if not partition.is_dir() or not list(partition.glob("*.parquet")):
        raise ValueError(f"{artifact} results are missing for {year}")
    return partition
