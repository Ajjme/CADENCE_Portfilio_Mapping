# Precomputed reference files

Small versions of the large raw inputs. The app reads these instead of the raw
files, which keeps each run's memory low and keeps the raw data out of every
Streamlit boot. `manifest.json` records what each file was built from.

| File | Built from | Used for |
| --- | --- | --- |
| `wind_return_periods.parquet` | `Data/Wind_Return_Periods/gev_return_periods.csv` | Each asset's nearest land wind grid cell and gust return levels |
| `zcta_county_cbsa.parquet` | NHGIS block-to-ZCTA and block-to-CBSA crosswalks | Each ZIP's county and CBSA |
| `zcta_boundaries_lookup.parquet` | TIGER 2020 ZCTA shapefile, simplified by about 11 m | Finding the ZIP each asset falls in |
| `zcta_boundaries_map.parquet` | TIGER 2020 ZCTA shapefile, simplified like the map always was | The ZIP / ZCTA results map |
| `fragility_curves.parquet` | `Data/Fragility_Curves/iecc2021` (1,440 files) | Every terrain-averaged fragility curve |

## Where the files are

Only `manifest.json` and this README are in git. The `.parquet` files are in the
`cadence-data` Cloudflare R2 bucket, under `precomputed/v2/`:
https://pub-70415b32649b4091baaff3a091a87a07.r2.dev/precomputed/v2

The Streamlit app and the FastAPI backend download any file that's missing here
when they start, and check each one's size against `manifest.json`. They need
the `CADENCE_DATA_URL` setting set to that address:

- Streamlit Community Cloud: the app's Settings → Secrets

  ```
  CADENCE_DATA_URL = "https://pub-70415b32649b4091baaff3a091a87a07.r2.dev/precomputed/v2"
  ```

- Your own computer, once for the conda environment:

  ```
  conda env config vars set CADENCE_DATA_URL=https://pub-70415b32649b4091baaff3a091a87a07.r2.dev/precomputed/v2
  ```

  then `conda deactivate` and `conda activate cadence-ui` again.

`.gitignore` keeps the downloaded files out of commits. Without the setting the
app falls back to the raw files, which aren't on `main` (below).

## Where the raw files are

The raw files are no longer on `main`. Every Streamlit boot used to download all
of them (about 9 GB), even though runs only need these small files. They are kept
at the `raw-data-v1` tag, and Git LFS still stores them.

## Rebuilding these files

Do this when a raw input changes, like when new wind results replace
`gev_return_periods.csv`.

1. From the repository root, restore the raw files (Git LFS downloads about 9 GB):

   ```
   git restore --source raw-data-v1 -- CADENCE/Data/Fragility_Curves/iecc2021 CADENCE/Data/Wind_Return_Periods/gev_return_periods.csv CADENCE/Data/Geography/Census_TIGER/raw/v2020/tl_2020_us_zcta520.zip CADENCE/Data/Geography/IPUMS_NHGIS/raw/v2020/nhgis_blk2010_cbsa2020.zip CADENCE/Data/Geography/IPUMS_NHGIS/raw/v2020/nhgis_blk2010_zcta2020/nhgis_blk2010_zcta2020.csv
   ```

   `.gitignore` keeps them out of commits, so they stay on your computer only.

2. Swap in any new raw file, then from the `CADENCE` folder run:

   ```
   python -m cadence.reference_data.precompute
   ```

   Add `--only wind` (or `zip_lookup`, `zip_boundaries`, `fragility`) to rebuild one file.

3. Upload the new `.parquet` files and `manifest.json` to a new folder in the
   bucket (`precomputed/v2/`), then change `CADENCE_DATA_URL` to it everywhere.
   A running app never reads a half-replaced set that way.

4. Commit the new `manifest.json`.

A new raw file also needs a new tag (`raw-data-v2`) so the next rebuild can find it.

### The v2 wind file

`precomputed/v2/` has the return levels adopted in December 2026: POT with a
wider prior on the shape at most cells, and the GEV with a flat prior at hurricane
cells, from the CONUS404_Processing repository (`pot_pilot/25_full_grid_fits.py`,
then `pot_pilot/28_adoption_files.py`). The CSV adds a `water` flag, so assets
match to the nearest land cell and the wind map leaves water see-through, and a
`shape_beyond_tested` flag for cells whose tail is heavier than the simulation
checks covered. The other files are the same as in `v1`.

## Wind map images

The React map's wind hazard layer is one image per return period, built from
`wind_return_periods.parquet`. Each pixel takes the gust of its nearest grid
cell, the same match the pipeline makes for each asset, in 5 mph bands. Cells over
water are see-through, and the bands come from land cells only.

| File | What it is |
| --- | --- |
| `map/wind_gusts_rp10.png` ... `map/wind_gusts_rp500.png` | The colored bands, one image per return period, in Web Mercator |
| `map/wind_gusts.json` | The images' map corners, and each band's range and color for the legend |

Like the `.parquet` files, they are in the R2 bucket (under `precomputed/v2/map/`)
and not in git. The browser loads them straight from there.

1. From the `CADENCE` folder, with `wind_return_periods.parquet` downloaded:

   ```
   python -m cadence.reference_data.wind_map
   ```

   It takes about 10 seconds and writes the files to `Data/Precomputed/map/`.

2. In the Cloudflare dashboard, open the `cadence-data` bucket, go into
   `precomputed/v2/`, create a `map` folder, and upload the 7 files into it.

3. The first time only, let the site read the bucket. In the bucket's
   **Settings → CORS Policy**, add:

   ```json
   [
     {
       "AllowedOrigins": [
         "https://cadence-frontend.cadence-mapping.workers.dev",
         "http://localhost:5173"
       ],
       "AllowedMethods": ["GET", "HEAD"],
       "AllowedHeaders": ["*"],
       "MaxAgeSeconds": 86400
     }
   ]
   ```

Rebuild them whenever `wind_return_periods.parquet` changes, and upload them with it.
