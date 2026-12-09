# Implementation plan

Status: provisional E00 baseline, 2026-12-07. Not a completed audit.

E00: pin commit, inspect all source/config and dependency boundaries, run baseline gates, record failures and scope mapping. Wave 1 E02/E08 plus E07/E10 continuous. Wave 2 E01/E03/E04/E06 and E05 baseline-only; E01 (platform extraction) moves code only after E02 and E08 land, so the moves do not conflict with their auth and storage changes. Wave 3 E09/E11/E12. Use branch per issue, red-green tests, PR evidence, human merge. No dates until capacity and baseline established. Block grant-overlap implementation until research scope reviewed.
