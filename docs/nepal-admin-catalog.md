# Nepal Administrative Catalog (Phase 3, Stage 3.2.2)

- **Dataset ID:** `nepal-admin-catalog-nso2021-fallback`
- **Dataset Version:** `1.0.0-provisional-nso2021`
- **Publication Status:** `PROVISIONAL_FALLBACK_VERIFIED`
- **Retrieval / Verification / Generation Date:** `2026-12-20`
- **Primary Implementation Files:**
  - Types: [`apps/api/src/modules/properties/data/nepal-admin-catalog.types.ts`](../apps/api/src/modules/properties/data/nepal-admin-catalog.types.ts)
  - Registry Data: [`apps/api/src/modules/properties/data/nepal-admin-catalog.data.ts`](../apps/api/src/modules/properties/data/nepal-admin-catalog.data.ts)
  - Catalog Service: [`apps/api/src/modules/properties/services/nepal-admin-catalog.service.ts`](../apps/api/src/modules/properties/services/nepal-admin-catalog.service.ts)
  - Module Wiring: [`apps/api/src/modules/properties/properties.module.ts`](../apps/api/src/modules/properties/properties.module.ts)

---

## 1. Architecture & Runtime Guarantees

- **Static, Version-Controlled Registry:** All `7` provinces, `77` districts, `753` local levels, provenance records, aliases, rename metadata, and the NSO mapping audit table are compiled directly into `nepal-admin-catalog.data.ts` and deep-frozen (`Object.freeze`).
- **Zero External Runtime Dependencies:** No external HTTP calls, no web scraping, and no database tables/migrations are used for administrative catalog lookups.
- **No Fabricated Coordinates or Labels:** Zero latitude/longitude/centroid fields exist anywhere in the catalog, and `nameNe` is preserved as `null` because neither verified government source supplies Devanagari labels.
- **Deterministic Non-Fuzzy Lookup:** `NepalAdminCatalogService` builds exact Unicode-NFC normalized lookup indexes at construction time and executes `validateCatalogIntegrity()` immediately. Unknown parent/target codes return `null` on optional getters or throw `NotFoundException` / `BadRequestException` on hierarchy and ward assertions. Legitimate cross-district homonyms (such as `Aurahi Rural Municipality` in Siraha `20216` and Dhanusa `20314`) return all matching records unless narrowed by `provinceCode` / `districtCode`.

---

## 2. Authoritative Sources & Fallback Provenance

| Role | Source | Version / Date | URL | Status |
|---|---|---|---|---|
| **Administrative Hierarchy** | MoHFS Nepal — NP Core IG `CodeSystem` | `v1.0.0` (`2026-10-14T11:17:36+00:00`) | `https://fhir.digitalhealth.gov.np/core/en/CodeSystem-nepal-administrative-location.json` | Accessed & Verified (`837` concepts) |
| **Intended Primary Ward Source** | MoFAGA — *Local Level Introduction Book 2081* | 2081 BS (2024) | `https://mofaga.gov.np/index.php/detail/3249` | **Unreachable** (`202.45.146.148:80/443` TCP timeout; `molcfaga.gov.np` reset; `sthaniya.gov.np` timeout) |
| **Authorized Fallback Ward Source** | National Statistics Office (NSO) — NPHC 2021 Table 35 (*Ward level Population and population density*, `P1`–`P7`) | NPHC 2021 (2078 BS) / Worksheet XML `2024-11-18` | `https://censusresults.nsonepal.gov.np/downloads/ward` | **Explicitly Authorized Provisional Fallback** |
| **National Aggregate Cross-Check** | NSO — *Statistical Pocket Book Nepal 2024* | 2024 (23rd Print) | `https://giwmscdnone.gov.np/media/pdf_upload/Statistical%20Pocket%20book%20-%20Nepal%202024-compressed_cdxhdwp.pdf` | Cross-checked (`7 / 77 / 753 / 6,743`) |

> **Important Limitation:** This registry uses **NSO NPHC 2021 (2078 BS)** census ward geography as an explicitly authorized historical fallback because the MoFAGA 2081 publication was unreachable. It **must not** be represented as a verified MoFAGA 2081 dataset.

---

## 3. Verified Registry Totals

- **Provinces:** `7`
- **Districts:** `77`
- **Local Levels:** `753`
  - `METROPOLITAN_CITY`: `6`
  - `SUB_METROPOLITAN_CITY`: `11`
  - `MUNICIPALITY`: `276`
  - `RURAL_MUNICIPALITY`: `460`
- **Total Wards:** `6,743` (every single local level verified with contiguous wards `1..wardCount`, positive integers, zero duplicates)
- **Key Spot Checks:**
  - `70907` — **Punarbas Municipality**, Kanchanpur (`709`), Sudurpashchim Province (`7`): `11` wards (`1..11`)
  - `70813` — **Dhangadhi Sub-Metropolitan City**, Kailali (`708`), Sudurpashchim Province (`7`): `19` wards (`1..19`)

---

## 4. Mapping Methodology & Alias / Rename Policy

1. **Code Preservation:** All MoHFS administrative codes (`1`, `709`, `70907`) remain exact strings. NSO's sequential national district numbers (`1..77`, e.g., Kanchanpur `72`, Chitawan `35`) were **never** assumed equal to MoHFS codes.
2. **1-to-1 Hierarchical Join:** Every one of the `753` MoHFS local levels was joined 1-to-1 to NSO `P1`–`P7` Table 35 rows via `(Province Code, Normalized District Name, Normalized Local-Level Name)`, plus explicit verified overrides for `Chitwan` (`313` <-> `CHITAWAN`) and `35` transliteration/spelling/rename pairs.
3. **Alias & Rename Rules:**
   - Canonical `nameEn` is always preserved verbatim from MoHFS `v1.0.0`.
   - Verified transliteration suffix forms (`Nagarpalika`, `Gaunpalika`/`Gaupalika`, `Upamahanagarpalika`, `Mahanagarpalika`) and attested NSO 2021 spelling/alternate names remain explicitly searchable via `aliases` and `renames`.
   - Where MoHFS `v1.0.0` and NSO 2021 reflect a local-level rename (e.g., `Yangwarak` / `Pathivara Yangwarak`, `Baraha` / `Barahachhetra`, `Bhokraha` / `Bhokraha Narsingh`, `Netrawati` / `Netrawati Dabjong`, `Likhu` / `Likhu Tamakoshi`, `Bhimsen` / `Bhimsenthapa`, `Kalika` / `Shuva Kalika`, `Bheri` / `Bheri Malika`, `Swami Kartik` / `Swamikartik Khapar`, `Bogatan` / `Bogatan Phudsil`), `effectiveDate` is kept `null` rather than invented.

---

## 5. NSO-to-MoHFS Non-Exact Mapping & Anomaly Audit (49 Records)

- **Zero ambiguous or unresolved records remain** across all `753` local levels.
- Among the `49` audited non-exact records:
  - **8 local levels** had split numeric NSO `gapa` codes on isolated boundary rows despite contiguous `1..N` ward sequences in the exact same province, district, and municipality (`10307`, `11201`, `20314`, `30404`, `31210`, `40503`, `41106`, `70905`). Original `rawLocalCodes` are preserved on `nsoCensus2021.rawLocalCodes` rather than discarded.
  - **1 local level** (`61003`, `Lekabeshi Municipality`) had lowercase `lekabeshiMunicipality` on ward `3` vs `LekabeshiMunicipality` on wards `1–2, 4–10`.
  - **42 local levels** (with 2 overlapping the split-code set: `10307` and `70905`) involved district spelling (`Chitwan`/`CHITAWAN`), transliteration, spacing, or official rename differences.

| MoHFS Code | District | Canonical MoHFS Name | Original NSO Raw Codes | Original NSO District / Local Names | Normalized Keys | Wards | Reason for Mapping | Manual Correction / Audit Action |
|---|---|---|---|---|---|---|---|---|
| `10107` | Taplejung | Yangwarak Rural Municipality | `1|1|7` | `TAPLEJUNG` / `Pathivara YangwarakGaunpalika` | `taplejung` / `pathivarayangwarakruralmunicipality` | 6 | MoHFS "Yangwarak Rural Municipality" corresponds to NSO 2021 "Pathivara YangwarakGaunpalika" (renamed unit, code suffix 07 / NSO gapa 7). | MoHFS "Yangwarak Rural Municipality" corresponds to NSO 2021 "Pathivara YangwarakGaunpalika" (renamed unit, code suffix 07 / NSO gapa 7). |
| `10307` | Solukhumbu | Solu Dudhakunda Municipality | `1|11|0, 1|11|7` | `SOLUKHUMBU` / `Solu DhudhakundaMunicipality` | `solukhumbu` / `soludhudhakundamunicipality` | 11 | Transliteration variant ("Dudhakunda" vs "Dhudhakunda") plus NSO row 916 (ward 11) has gapa code 0 while rows 917-926 (wards 1-10) have gapa code 7. | Grouped split NSO gapa codes (1/11/0, 1/11/7) within unambiguous (Province 1, District "SOLUKHUMBU", Local="Solu DhudhakundaMunicipality") after verifying contiguous wards 1..11; anomalous rows: row 916 (ward 11) gapa=0. / Transliteration variant ("Dudhakunda" vs "Dhudhakunda") plus NSO row 916 (ward 11) has gapa code 0 while rows 917-926 (wards 1-10) have gapa code 7. |
| `10305` | Solukhumbu | Thulung Dudhkoushi Rural Municipality | `1|11|5` | `SOLUKHUMBU` / `Thulung DudhkoshiGaunpalika` | `solukhumbu` / `thulungdudhkoshiruralmunicipality` | 9 | Transliteration variant: MoHFS "Dudhkoushi" vs NSO "Dudhkoshi". | Transliteration variant: MoHFS "Dudhkoushi" vs NSO "Dudhkoshi". |
| `10603` | Bhojpur | Tyamke Maiyum Rural Municipality | `1|10|3` | `BHOJPUR` / `TemkemaiyumGaunpalika` | `bhojpur` / `temkemaiyumruralmunicipality` | 9 | Transliteration variant: MoHFS "Tyamke Maiyum" vs NSO "Temkemaiyum". | Transliteration variant: MoHFS "Tyamke Maiyum" vs NSO "Temkemaiyum". |
| `10705` | Dhankuta | Sahidbhumi Rural Municipality | `1|7|5` | `DHANKUTA` / `ShahidbhumiGaunpalika` | `dhankuta` / `shahidbhumiruralmunicipality` | 7 | Transliteration variant: MoHFS "Sahidbhumi" vs NSO "Shahidbhumi". | Transliteration variant: MoHFS "Sahidbhumi" vs NSO "Shahidbhumi". |
| `11003` | Ilam | Ilam Municipality | `1|3|3` | `ILAM` / `IllamMunicipality` | `ilam` / `illammunicipality` | 12 | Spelling variant: MoHFS "Ilam" vs NSO "Illam". | Spelling variant: MoHFS "Ilam" vs NSO "Illam". |
| `11201` | Morang | Miklajung Rural Municipality | `1|5|1, 1|5|8` | `MORANG` / `MiklajungGaunpalika` | `morang` / `miklajungruralmunicipality` | 9 | NSO row-level anomaly within exact same province/district/local unit. | Grouped split NSO gapa codes (1/5/1, 1/5/8) within unambiguous (Province 1, District "MORANG", Local="MiklajungGaunpalika") after verifying contiguous wards 1..9; anomalous rows: row 428 (ward 1) gapa=8, row 429 (ward 2) gapa=8, row 430 (ward 3) gapa=8, row 431 (ward 4) gapa=8, row 432 (ward 5) gapa=8, row 433 (ward 6) gapa=8, row 434 (ward 7) gapa=8, row 435 (ward 8) gapa=8. |
| `11302` | Sunsari | Baraha Municipality | `1|6|2` | `SUNSARI` / `BarahachhetraMunicipality` | `sunsari` / `barahachhetramunicipality` | 11 | Renamed unit: MoHFS "Baraha Municipality" vs NSO "BarahachhetraMunicipality" (code suffix 02 / NSO gapa 2). | Renamed unit: MoHFS "Baraha Municipality" vs NSO "BarahachhetraMunicipality" (code suffix 02 / NSO gapa 2). |
| `11304` | Sunsari | Bhokraha Rural Municipality | `1|6|4` | `SUNSARI` / `Bhokraha NarsinghGaunpalika` | `sunsari` / `bhokrahanarsinghruralmunicipality` | 8 | Renamed unit: MoHFS "Bhokraha Rural Municipality" vs NSO "Bhokraha NarsinghGaunpalika" (code suffix 04 / NSO gapa 4). | Renamed unit: MoHFS "Bhokraha Rural Municipality" vs NSO "Bhokraha NarsinghGaunpalika" (code suffix 04 / NSO gapa 4). |
| `11310` | Sunsari | Harinagara Rural Municipality | `1|6|10` | `SUNSARI` / `HarinagarGaunpalika` | `sunsari` / `harinagarruralmunicipality` | 7 | Spelling variant: MoHFS "Harinagara" vs NSO "Harinagar". | Spelling variant: MoHFS "Harinagara" vs NSO "Harinagar". |
| `11405` | Udayapur | Limchungbung Rural Municipality | `1|14|7` | `UDAYAPUR` / `LimchunbungGaunpalika` | `udayapur` / `limchunbungruralmunicipality` | 5 | Spelling variant: MoHFS "Limchungbung" vs NSO "Limchunbung". | Spelling variant: MoHFS "Limchungbung" vs NSO "Limchunbung". |
| `20314` | Dhanusa | Aurahi Rural Municipality | `2|17|14, 2|17|16` | `DHANUSA` / `AurahiGaunpalika` | `dhanusa` / `aurahiruralmunicipality` | 6 | NSO row-level anomaly within exact same province/district/local unit. | Grouped split NSO gapa codes (2/17/14, 2/17/16) within unambiguous (Province 2, District "DHANUSA", Local="AurahiGaunpalika") after verifying contiguous wards 1..6; anomalous rows: row 332 (ward 1) gapa=16, row 333 (ward 2) gapa=16, row 334 (ward 3) gapa=16, row 335 (ward 4) gapa=16, row 336 (ward 5) gapa=16. |
| `20315` | Dhanusa | Janakpur Sub-Metropolitan City | `2|17|15` | `DHANUSA` / `JanakpurdhamSub-Metropolitian City` | `dhanusa` / `janakpurdhamsubmetropolitan` | 25 | Official variant: MoHFS "Janakpur Sub-Metropolitan City" vs NSO "JanakpurdhamSub-Metropolitian City". | Official variant: MoHFS "Janakpur Sub-Metropolitan City" vs NSO "JanakpurdhamSub-Metropolitian City". |
| `20611` | Rautahat | Baudhimai Municipality | `2|32|11` | `RAUTAHAT` / `BoudhimaiMunicipality` | `rautahat` / `boudhimaimunicipality` | 9 | Transliteration variant: MoHFS "Baudhimai" vs NSO "Boudhimai". | Transliteration variant: MoHFS "Baudhimai" vs NSO "Boudhimai". |
| `20712` | Bara | Simraungadh Municipality | `2|33|12` | `BARA` / `SimroungadhMunicipality` | `bara` / `simroungadhmunicipality` | 11 | Transliteration variant: MoHFS "Simraungadh" vs NSO "Simroungadh". | Transliteration variant: MoHFS "Simraungadh" vs NSO "Simroungadh". |
| `30205` | Sindhupalchok | Melamchi Municipality | `3|23|5` | `SINDHUPALCHOK` / `MelanchiMunicipality` | `sindhupalchok` / `melanchimunicipality` | 13 | Spelling variant: MoHFS "Melamchi" vs NSO "Melanchi". | Spelling variant: MoHFS "Melamchi" vs NSO "Melanchi". |
| `30405` | Dhading | Netrawati Rural Municipality | `3|30|5` | `DHADING` / `Netrawati DabjongGaunpalika` | `dhading` / `netrawatidabjongruralmunicipality` | 5 | Renamed unit: MoHFS "Netrawati Rural Municipality" vs NSO "Netrawati DabjongGaunpalika" (code suffix 05 / NSO gapa 5). | Renamed unit: MoHFS "Netrawati Rural Municipality" vs NSO "Netrawati DabjongGaunpalika" (code suffix 05 / NSO gapa 5). |
| `30404` | Dhading | Tripurasundari Rural Municipality | `3|30|10, 3|30|4` | `DHADING` / `TripurasundariGaunpalika` | `dhading` / `tripurasundariruralmunicipality` | 7 | NSO row-level anomaly within exact same province/district/local unit. | Grouped split NSO gapa codes (3/30/10, 3/30/4) within unambiguous (Province 3, District "DHADING", Local="TripurasundariGaunpalika") after verifying contiguous wards 1..7; anomalous rows: row 918 (ward 1) gapa=10, row 919 (ward 2) gapa=10, row 920 (ward 3) gapa=10, row 921 (ward 4) gapa=10, row 922 (ward 5) gapa=10, row 923 (ward 6) gapa=10. |
| `30506` | Nuwakot | Meghang Rural Municipality | `3|28|6` | `NUWAKOT` / `MyagangGaunpalika` | `nuwakot` / `myagangruralmunicipality` | 6 | Transliteration variant: MoHFS "Meghang" vs NSO "Myagang". | Transliteration variant: MoHFS "Meghang" vs NSO "Myagang". |
| `31003` | Ramechhap | Likhu Rural Municipality | `3|21|3` | `RAMECHHAP` / `Likhu TamakoshiGaunpalika` | `ramechhap` / `likhutamakoshiruralmunicipality` | 7 | Renamed unit: MoHFS "Likhu Rural Municipality" (Ramechhap) vs NSO "Likhu TamakoshiGaunpalika" (code suffix 03 / NSO gapa 3). | Renamed unit: MoHFS "Likhu Rural Municipality" (Ramechhap) vs NSO "Likhu TamakoshiGaunpalika" (code suffix 03 / NSO gapa 3). |
| `31210` | Makwanpur | Bagmati Rural Municipality | `3|31|10, 3|31|6` | `MAKWANPUR` / `BagmatiGaunpalika` | `makwanpur` / `bagmatiruralmunicipality` | 9 | NSO row-level anomaly within exact same province/district/local unit. | Grouped split NSO gapa codes (3/31/10, 3/31/6) within unambiguous (Province 3, District "MAKWANPUR", Local="BagmatiGaunpalika") after verifying contiguous wards 1..9; anomalous rows: row 925 (ward 1) gapa=6, row 926 (ward 2) gapa=6, row 927 (ward 3) gapa=6, row 928 (ward 4) gapa=6, row 929 (ward 5) gapa=6, row 930 (ward 6) gapa=6, row 931 (ward 7) gapa=6. |
| `31304` | Chitwan | Bharatpur Metropolitan City | `3|35|4` | `CHITAWAN` / `BharatpurMetropolitian City` | `chitawan` / `bharatpurmetropolitan` | 29 | NSO province 3 district "CHITAWAN" maps to MoHFS "Chitwan" (313). | District spelling equivalence Chitawan -> Chitwan. |
| `31303` | Chitwan | Ichchha Kamana Rural Municipality | `3|35|3` | `CHITAWAN` / `Ichchha KamanaGaunpalika` | `chitawan` / `ichchhakamanaruralmunicipality` | 7 | NSO province 3 district "CHITAWAN" maps to MoHFS "Chitwan" (313). | District spelling equivalence Chitawan -> Chitwan. |
| `31302` | Chitwan | Kalika Municipality | `3|35|2` | `CHITAWAN` / `KalikaMunicipality` | `chitawan` / `kalikamunicipality` | 11 | NSO province 3 district "CHITAWAN" maps to MoHFS "Chitwan" (313). | District spelling equivalence Chitawan -> Chitwan. |
| `31306` | Chitwan | Khairahani Municipality | `3|35|6` | `CHITAWAN` / `KhairahaniMunicipality` | `chitawan` / `khairahanimunicipality` | 13 | NSO province 3 district "CHITAWAN" maps to MoHFS "Chitwan" (313). | District spelling equivalence Chitawan -> Chitwan. |
| `31307` | Chitwan | Madi Municipality | `3|35|7` | `CHITAWAN` / `MadiMunicipality` | `chitawan` / `madimunicipality` | 9 | NSO province 3 district "CHITAWAN" maps to MoHFS "Chitwan" (313). | District spelling equivalence Chitawan -> Chitwan. |
| `31301` | Chitwan | Rapti Municipality | `3|35|1` | `CHITAWAN` / `RaptiMunicipality` | `chitawan` / `raptimunicipality` | 13 | NSO province 3 district "CHITAWAN" maps to MoHFS "Chitwan" (313). | District spelling equivalence Chitawan -> Chitwan. |
| `31305` | Chitwan | Ratnanagar Municipality | `3|35|5` | `CHITAWAN` / `RatnanagarMunicipality` | `chitawan` / `ratnanagarmunicipality` | 16 | NSO province 3 district "CHITAWAN" maps to MoHFS "Chitwan" (313). | District spelling equivalence Chitawan -> Chitwan. |
| `40106` | Gorkha | Bhimsen Rural Municipality | `4|36|6` | `GORKHA` / `BhimsenthapaGaunpalika` | `gorkha` / `bhimsenthaparuralmunicipality` | 8 | Renamed unit: MoHFS "Bhimsen Rural Municipality" vs NSO "BhimsenthapaGaunpalika" (code suffix 06 / NSO gapa 6). | Renamed unit: MoHFS "Bhimsen Rural Municipality" vs NSO "BhimsenthapaGaunpalika" (code suffix 06 / NSO gapa 6). |
| `40201` | Manang | Narapabhumi Rural Municipality | `4|41|1` | `MANANG` / `Narpa BhumiGaunpalika` | `manang` / `narpabhumiruralmunicipality` | 5 | Spelling/spacing variant: MoHFS "Narapabhumi" vs NSO "Narpa Bhumi". | Spelling/spacing variant: MoHFS "Narapabhumi" vs NSO "Narpa Bhumi". |
| `40204` | Manang | Nashon Rural Municipality | `4|41|4` | `MANANG` / `NasonGaunpalika` | `manang` / `nasonruralmunicipality` | 9 | Transliteration variant: MoHFS "Nashon" vs NSO "Nason". | Transliteration variant: MoHFS "Nashon" vs NSO "Nason". |
| `40503` | Kaski | Annapurna Rural Municipality | `4|40|1, 4|40|3` | `KASKI` / `AnnapurnaGaunpalika` | `kaski` / `annapurnaruralmunicipality` | 11 | NSO row-level anomaly within exact same province/district/local unit. | Grouped split NSO gapa codes (4/40/1, 4/40/3) within unambiguous (Province 4, District "KASKI", Local="AnnapurnaGaunpalika") after verifying contiguous wards 1..11; anomalous rows: row 355 (ward 1) gapa=1, row 356 (ward 2) gapa=1, row 357 (ward 3) gapa=1, row 358 (ward 4) gapa=1, row 359 (ward 5) gapa=1, row 360 (ward 6) gapa=1, row 361 (ward 7) gapa=1, row 362 (ward 8) gapa=1. |
| `40605` | Lamjung | Besishahar Municipality | `4|37|5` | `LAMJUNG` / `BensishaharMunicipality` | `lamjung` / `bensishaharmunicipality` | 11 | Transliteration variant: MoHFS "Besishahar" vs NSO "Bensishahar". | Transliteration variant: MoHFS "Besishahar" vs NSO "Bensishahar". |
| `40803` | Nawalparasi East | Bungdikali Rural Municipality | `4|76|3` | `NAWALPARASI (EAST)` / `BaudikaliGaunpalika` | `nawalparasieast` / `baudikaliruralmunicipality` | 6 | Transliteration variant: MoHFS "Bungdikali" vs NSO "Baudikali". | Transliteration variant: MoHFS "Bungdikali" vs NSO "Baudikali". |
| `41106` | Baglung | Nisikhola Rural Municipality | `4|45|0, 4|45|6` | `BAGLUNG` / `NisikholaGaunpalika` | `baglung` / `nisikholaruralmunicipality` | 7 | NSO row-level anomaly within exact same province/district/local unit. | Grouped split NSO gapa codes (4/45/0, 4/45/6) within unambiguous (Province 4, District "BAGLUNG", Local="NisikholaGaunpalika") after verifying contiguous wards 1..7; anomalous rows: row 659 (ward 7) gapa=0. |
| `50203` | Rolpa | Paribartan Rural Municipality | `5|53|3` | `ROLPA` / `PariwartanGaunpalika` | `rolpa` / `pariwartanruralmunicipality` | 6 | Transliteration variant: MoHFS "Paribartan" vs NSO "Pariwartan". | Transliteration variant: MoHFS "Paribartan" vs NSO "Pariwartan". |
| `50202` | Rolpa | Thabang Rural Municipality | `5|53|2` | `ROLPA` / `ThawangGaunpalika` | `rolpa` / `thawangruralmunicipality` | 5 | Transliteration variant: MoHFS "Thabang" vs NSO "Thawang". | Transliteration variant: MoHFS "Thabang" vs NSO "Thawang". |
| `50308` | Pyuthan | Airawati Rural Municipality | `5|52|8` | `PYUTHAN` / `AairawatiGaunpalika` | `pyuthan` / `aairawatiruralmunicipality` | 6 | Transliteration variant: MoHFS "Airawati" vs NSO "Aairawati". | Transliteration variant: MoHFS "Airawati" vs NSO "Aairawati". |
| `50303` | Pyuthan | Jhimruk Rural Municipality | `5|52|3` | `PYUTHAN` / `JhimarukGaunpalika` | `pyuthan` / `jhimarukruralmunicipality` | 8 | Transliteration variant: MoHFS "Jhimruk" vs NSO "Jhimaruk". | Transliteration variant: MoHFS "Jhimruk" vs NSO "Jhimaruk". |
| `50305` | Pyuthan | Swargadwari Municipality | `5|52|5` | `PYUTHAN` / `SworgadwariMunicipality` | `pyuthan` / `sworgadwarimunicipality` | 9 | Transliteration variant: MoHFS "Swargadwari" vs NSO "Sworgadwari". | Transliteration variant: MoHFS "Swargadwari" vs NSO "Sworgadwari". |
| `50412` | Gulmi | Rurukshetra Rural Municipality | `5|46|12` | `GULMI` / `RuruchhetraGaunpalika` | `gulmi` / `ruruchhetraruralmunicipality` | 6 | Official/spelling variant: MoHFS "Rurukshetra Rural Municipality" vs NSO "RuruchhetraGaunpalika". | Official/spelling variant: MoHFS "Rurukshetra Rural Municipality" vs NSO "RuruchhetraGaunpalika". |
| `60201` | Mugu | Mugumkarmarog Rural Municipality | `6|65|1` | `MUGU` / `MugumakarmarogGaunpalika` | `mugu` / `mugumakarmarogruralmunicipality` | 9 | Spelling variant: MoHFS "Mugumkarmarog" vs NSO "Mugumakarmarog". | Spelling variant: MoHFS "Mugumkarmarog" vs NSO "Mugumakarmarog". |
| `60509` | Kalikot | Kalika Rural Municipality | `6|64|9` | `KALIKOT` / `Shuva KalikaGaunpalika` | `kalikot` / `shuvakalikaruralmunicipality` | 8 | Renamed unit: MoHFS "Kalika Rural Municipality" (Kalikot) vs NSO "Shuva KalikaGaunpalika" (code suffix 09 / NSO gapa 9). | Renamed unit: MoHFS "Kalika Rural Municipality" (Kalikot) vs NSO "Shuva KalikaGaunpalika" (code suffix 09 / NSO gapa 9). |
| `60706` | Jajarkot | Bheri Municipality | `6|61|6` | `JAJARKOT` / `Bheri MalikaMunicipality` | `jajarkot` / `bherimalikamunicipality` | 13 | Former/variant name in NSO: MoHFS "Bheri Municipality" vs NSO "Bheri MalikaMunicipality" (code suffix 06 / NSO gapa 6). | Former/variant name in NSO: MoHFS "Bheri Municipality" vs NSO "Bheri MalikaMunicipality" (code suffix 06 / NSO gapa 6). |
| `60707` | Jajarkot | Nalagad Municipality | `6|61|7` | `JAJARKOT` / `NalgadMunicipality` | `jajarkot` / `nalgadmunicipality` | 13 | Spelling variant: MoHFS "Nalagad" vs NSO "Nalgad". | Spelling variant: MoHFS "Nalagad" vs NSO "Nalgad". |
| `61003` | Surkhet | Lekabeshi Municipality | `6|59|3` | `SURKHET` / `LekabeshiMunicipality` / `lekabeshiMunicipality` | `surkhet` / `lekabeshimunicipality` | 10 | NSO row-level anomaly within exact same province/district/local unit. | Normalized inconsistent NSO capitalization (LekabeshiMunicipality vs lekabeshiMunicipality) after verifying contiguous single-row wards 1..10. |
| `70104` | Bajura | Swami Kartik Rural Municipality | `7|67|4` | `BAJURA` / `Swamikartik KhaparGaunpalika` | `bajura` / `swamikartikkhaparruralmunicipality` | 5 | Renamed unit: MoHFS "Swami Kartik Rural Municipality" vs NSO "Swamikartik KhaparGaunpalika" (code suffix 04 / NSO gapa 4). | Renamed unit: MoHFS "Swami Kartik Rural Municipality" vs NSO "Swamikartik KhaparGaunpalika" (code suffix 04 / NSO gapa 4). |
| `70607` | Doti | Bogatan Rural Municipality | `7|70|7` | `DOTI` / `Bogatan PhudsilGaunpalika` | `doti` / `bogatanphudsilruralmunicipality` | 7 | Renamed unit: MoHFS "Bogatan Rural Municipality" vs NSO "Bogatan PhudsilGaunpalika" (code suffix 07 / NSO gapa 7). | Renamed unit: MoHFS "Bogatan Rural Municipality" vs NSO "Bogatan PhudsilGaunpalika" (code suffix 07 / NSO gapa 7). |
| `70905` | Kanchanpur | Dodharachadani Municipality | `7|72|3, 7|72|5` | `KANCHANPUR` / `Dodhara ChandaniMunicipality` | `kanchanpur` / `dodharachandanimunicipality` | 10 | Spelling/spacing variant ("Dodharachadani" vs "Dodhara Chandani") plus NSO rows 508-516 (wards 1-9) have gapa code 3 while row 517 (ward 10) has gapa code 5. | Grouped split NSO gapa codes (7/72/3, 7/72/5) within unambiguous (Province 7, District "KANCHANPUR", Local="Dodhara ChandaniMunicipality") after verifying contiguous wards 1..10; anomalous rows: row 508 (ward 1) gapa=3, row 509 (ward 2) gapa=3, row 510 (ward 3) gapa=3, row 511 (ward 4) gapa=3, row 512 (ward 5) gapa=3, row 513 (ward 6) gapa=3, row 514 (ward 7) gapa=3, row 515 (ward 8) gapa=3, row 516 (ward 9) gapa=3. / Spelling/spacing variant ("Dodharachadani" vs "Dodhara Chandani") plus NSO rows 508-516 (wards 1-9) have gapa code 3 while row 517 (ward 10) has gapa code 5. |

---

## 6. Safe Future Upgrade Path (MoFAGA 2081 or Nepali Labels)

When `https://mofaga.gov.np/index.php/detail/3249` (*Local Level Introduction Book 2081*) or an official Nepali Devanagari authoritative publication becomes accessible:
1. Archive the downloaded official source alongside its SHA-256 hash, publisher, publication date, and retrieval date.
2. Re-run deterministic comparison against all `753` MoHFS `v1.0.0` records, flagging every added/removed/renamed unit or changed ward count before updating data.
3. Preserve stable MoHFS codes unless an authoritative source splits/merges units; update `effectiveDate` only from verified Gazette/MoFAGA dates.
4. Bump `datasetVersion` (e.g., `2.0.0-mofaga2081`), update `NEPAL_ADMIN_DATASET_METADATA`, and verify `nepal-admin-catalog.data.spec.ts` and `nepal-admin-catalog.service.spec.ts` pass in full.
