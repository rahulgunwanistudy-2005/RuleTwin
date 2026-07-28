# Golden Demo Results

- Dataset seed: `42`
- Applicants: `300`
- Broken eligible: **15**
- Corrected eligible: **85**
- Decision flips: **70**

| Country | N | Broken eligible | Broken rate | Fixed eligible | Fixed rate |
|---|---:|---:|---:|---:|---:|
| Nigeria | 114 | 15 | 13.2% | 15 | 13.2% |
| Ghana | 64 | 0 | 0.0% | 27 | 42.2% |
| Senegal | 48 | 0 | 0.0% | 14 | 29.2% |
| Sierra Leone | 33 | 0 | 0.0% | 13 | 39.4% |
| Liberia | 19 | 0 | 0.0% | 8 | 42.1% |
| Gambia | 22 | 0 | 0.0% | 8 | 36.4% |

## Golden assertions

1. Every non-Nigerian country is at 0% under the broken policy.
2. Nigeria is unchanged after the fix.
3. Every flipped decision moves from ineligible to eligible.
4. Every flipped broken trace contains `GLOBAL_PILOT_REGION_CONSTRAINT`.
5. Re-delivery of a shard or webhook never changes these counts.
