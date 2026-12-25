# Market Research Summary — Plan 2: Overseas White-Space Brands (Not Yet in HK)

- **Date:** 2026-12-25
- **Scope:** Overseas-popular designer lamp brands matching Louis Poulsen buyer taste DNA that are **absent or under-represented in Hong Kong retail** (`L0` pure absent, `L1` trade-only / B2B, `L2` cross-border-only).
- **Hard Filters:**
  - `L0 + L1 + L2` only (active HK retail showrooms = `L3`, excluded via Gate A)
  - Native `220–240V` (EU/UK/AU/KR) or `USB-C` / universal `100–240V` rechargeable editions only — **`100V` / `120V`-only corded lamps excluded**
  - Both zero-HK-awareness cult studios and established overseas icons included
- **FX Reference (`open.er-api.com`, 2026-12-25):** `€1 = HK$8.3868` · `£1 = HK$10.0184` · `A$1 = HK$5.1080` · `US$1 = HK$7.8355` · `NT$1 = HK$0.2375` · `₩1,000 = HK$5.870`
- **Interactive Dashboard:** `/admin/research` → **Plan 2: White-Space (12)** (live adjustable sliders, presets, L0/L1/L2 scatter & breakdown charts, product photos, Muse Prompt 3 IG/Meta audit, Gate A exclusion matrix, and 37 cited sources).
- **Sources Integrated:** Official brand sites, `Mohd` supplier check, `Finnish Design Shop`, `Lane Crawford`, `Chillight Store`, `La Deux`, `Polluxx`, `Huda Lighting`, `Zodiac Lighting`, `M+ Shop`, `SSENSE`, **Muse Bot Plan 2 Meta Report**, and **Muse Prompt 3 12-Brand Verification Audit** (`report.md`, `2026-12-25`).

> Note: `/root/Knowledge/Projects/lamp/` is mounted read-only in this environment, so this summary is saved to `docs/findings/` and the conversation artifact directory.

---

## 1. Default Ranking (Balanced: 25 / 20 / 15 / 15 / 15 / 10 — Post Muse Prompt 3)

Weights: **Overseas Popularity 25% · Missing in HK 20% · LP Vibe & Craft 15% · HK Power & Shipping 15% · Margin & Supply 15% · Easy Sell & Risk 10%**.

| Rank | Brand | Origin | WS Level | Mohd EU | IG Followers (`2026-12-25`) | Organic | Overseas Ref (HKD eq*) | Default Score | Tier |
|---:|---|---|---:|:---:|---:|---|---:|---:|:---:|
| 1 | **GRAU** | DE | L1 | No* | `33,614` (`@grau`) | Med | HK$3,179–3,372 | **85.5** | A |
| 2 | **KIMU 柒木設計** | TW | L2 | No | `26,132` (`@kimu_design`) | Med | HK$1,397–1,500 | **81.0** | A |
| 3 | **Vaarnii** | FI | L2 | No | `48,655` (`@vaarnii`) | Low–Med | HK$2,055–11,699 | **80.6** | A |
| 4 | **Moongkle 뭉클** | KR | L0 | No | `69,161` (`@moongklelighting_official`) | Med | HK$399–948 | **78.8** | A |
| 5 | **RUBN** | SE | L0 | Yes | `25,876` (`@rubnlighting`) | Low | HK$4,126–10,769 | **78.7** | A |
| 6 | **Karman** | IT | L1 | Yes | `82,100` (`@karmanitalia`) | Low | HK$1,258–2,097 | **78.2** | A |
| 7 | **Bover** | ES | L1 | Yes | `85,880` (`@boverbarcelona`) | Low | HK$2,516–5,032 | **77.8** | A |
| 8 | **NEOZ** | AU | L1 | No | `5,358` (`@neozlighting`) | Low | HK$1,215–1,992 | **76.7** | A |
| 9 | **LUMIR** | KR | L2 | No | `35,663` (`@lumirlight`) | Med | HK$704–1,551 | **75.9** | A |
| 10 | **Original BTC** | GB | L2 | Yes | `153,088` (`@originalbtc`) | Low | HK$1,252–3,632 | **74.7** | B |
| 11 | **Helle Mardahl** | DK | L2 | No | `223,747` (`@hellemardahl`) | Low | HK$10,693–15,725 | **72.3** | B |
| 12 | **Articolo Studios** | AU | L1 | No | `190,065` (`@articolostudios`) | Low | HK$12,000–28,000 (est.) | **69.9** | B |

*\*Overseas reference prices are ex-shipping at live FX rates; Articolo Studios has POA / trade-only pricing with overseas listing "from $2,250" (currency unlabelled).*

---

## 2. How Rankings Shift Under Alternative Strategies

| Preset Strategy | Top 5 Ranking | Key Movers vs Default |
|---|---|---|
| **L0/L1 Rarity First** (`15/45/10/10/10/10`) | 1. GRAU (`85.0`) · 2. **RUBN** (`84.0`) · 3. **Moongkle** (`83.2`) · 4. KIMU (`83.1`) · 5. Vaarnii (`81.1`) | Pure `L0` **RUBN** jumps **+3** to #2; **Moongkle** climbs **+1** |
| **Margin & Mohd First** (`15/15/10/15/40/5`) | 1. GRAU (`82.6`) · 2. **Karman** (`79.0`) · 3. **RUBN** (`79.0`) · 4. **Bover** (`77.8`) · 5. KIMU (`76.0`) | Mohd-stocked EU lines surge: **Karman +4**, **Original BTC +4** (`76.0`), **Bover +3** |
| **Portable & HK Power** (`20/15/15/30/10/10`) | 1. GRAU (`86.8`) · 2. KIMU (`81.3`) · 3. Moongkle (`80.9`) · 4. **NEOZ** (`80.2`) · 5. Vaarnii (`80.1`) | **NEOZ +4**, **LUMIR +3** (`79.4`) |

---

## 2b. Muse Prompt 3 — 12-Brand IG / Meta Verification Audit (`2026-12-25`)

- **Zero hidden `L3` dealers found:** All 12 Plan 2 brands returned `"None in sampled check"` for HK Meta/Threads/FB sellers (private groups, Stories & DM-only 代購 remain invisible).
- **Top 3 viral-ready for HK:** **GRAU Salt** (strongest photo pull + real creator layer; watch `Simig "Nomade"` US$137.93–140.23 lookalike), **KIMU New Old Portable** (reel-friendly 2-style washi lantern; launch/crowdfunding driven), and **LUMIR Yeolmae/R** (compact-flat gift appeal; heavily ad/gift seeded).
- **Artificial / risk flags:**
  - **LUMIR:** most seeded in cohort (680-comment giveaway) + recent **hacked-account warning** on `@lumirlight`.
  - **Original BTC:** dropped to **Tier B (`74.7`)** — **NEXT `HK$427` (`£45–48`) rechargeable lookalike** silently substitutes `£345` non-dimmable original, plus HK `"BTC"` search returned `6/9` crypto hits and `0` lamp hits.
  - **Helle Mardahl:** `223,747` IG followers overstate lamp buzz — candy glassware dominates the grid.
  - **NEOZ:** much smaller consumer IG reach (`5,358`) than hospitality prestige implied; `Cooee 1c` surfaced more than `2c`.
  - **Threads CLI:** no linked account (Threads evidence is search-index based); absence of voltage/battery complaints in sampled threads does not prove zero issues.

---

## 3. Gate A Exclusion Matrix — Caught as `L3` (Already in HK)

Several brands recommended by Muse Bot or global roundups were **excluded** after checking HK dealers:

| Brand | Origin | Verified HK Presence | Notes |
|---|---|---|---|
| **Ambientec** | JP | COLOURLIVING Wan Chai (official dealer) | Muse #2 pick — already Plan 1 #5 (Tier A) |
| **Tala** | UK | Lane Crawford HK + roomette.hk | Muse #3 pick — caught via Gate A |
| **Pholc** | SE | Chillight Store (Kwun Tong showroom) | Muse #7 pick — caught via Gate A |
| **SEEDDESIGN 喜的燈飾** | TW | TriLight Zone (Lai Chi Kok) + Lane Crawford + Price.com.hk | Muse #8 pick — caught via Gate A |
| **Astep** | IT / DK | Wool Studio (Sai Ying Pun) | Official HK partner |
| **New Works & FRAMA** | DK | Wool Studio HK | Confirmed HK-present (FRAMA also has DIY clone noise) |
| **DCW éditions & Petite Friture** | FR | HOMELESS.hk | Confirmed HK-present |
| **Davide Groppi** | IT | ANARTA Wan Chai | Editorial & project presence |
| **Ross Gardam / Lee Broom / J. Adams & Co.** | AU / UK | Archetypal HK / Soho House HK | Confirmed HK-present |
| **Bocci / Örsjö / Wästberg** | CA / SE | HK dealer page / Chillight Store Kwun Tong | Excluded from clean white space |

---

## 4. Mohd EU Supplier Check (Import Feasibility)

- **Confirmed on Mohd (4 of 12 Plan 2 core brands — verified live HTTP 200 on `/en/brands.html`, `2026-12-25`):** `Original BTC`, `RUBN`, `Karman`, `Bover` *(plus L3 exclusions Tala/Pholc and reserves Martinelli Luce/Atelier Areti).*
- **Absent on Mohd (direct outreach required):** `GRAU` / `Tobias Grau` *(corrected `2026-12-25`: both `/brands/grau.html` and `/brands/tobias-grau.html` return 404 — raw `marginSupply` score left unchanged pending your review)*, `Vaarnii`, `KIMU`, `LUMIR`, `Moongkle`, `NEOZ`, `Helle Mardahl`, `Articolo Studios`.

---

## 5. Key Trends & Strategic Takeaways

1. **Cordless portable as ritual object** leads 2025–2026 overseas momentum (`GRAU Salt`, `KIMU` portable, `LUMIR`, `Moongkle`, `NEOZ`).
2. **Mushroom silhouettes are shifting** away from white plastic toward anodised metal, brass, ceramic, washi paper, and hand-blown glass.
3. **Cleanest Drop-2 pilot trio:** **GRAU** (`Salt Portable`, USB-C, direct EU retail — not on Mohd), **RUBN** (`Lektor Table`, pure `L0`, Mohd), and **Original BTC** (`Hector Medium Dome`, native UK Type-G plug, Mohd — watch NEXT lookalike) or **Karman** (`Papiria`, USB-C entry, Mohd).
4. **Best Asian storytelling differentiator:** **KIMU 柒木設計** (`New Old Portable`, USB-C only — strictly exclude 110V TW corded editions!).
5. **High-margin watchout:** Taiwan/Korea direct sellers (`LUMIR`, `Moongkle`) ship directly to HK at low retail prices, compressing standalone margins — better suited for bundles/entry gifts than flagship drops.

---

## 6. Coverage Limits & Optional Next Step

- **Muse Bot caveats:** Partial Instagram/Meta rate limits (HTTP 429) and no linked Threads account; organic HK absence checks are sampled rather than exhaustive.
- **No search-volume API:** No Google Trends / Ahrefs / Keyword Planner data — verify top finalists manually in Google Trends HK.
- **Fragility & trade exclusivity:** `Helle Mardahl` (hand-blown glass) carries extreme air-freight breakage risk; `Articolo Studios` (`La Deux` Kowloon) is trade-exclusive with POA pricing.
- **LEGAL-01 reminder:** Parallel-import rights and trademark/reseller-disclosure risks are commercial observations only, not legal advice.
- **Next optional checks:** Confirm unlabelled currency (`$` = USD vs AUD/local) on `Helle Mardahl` and `Articolo Studios`, and run a manual Google Trends HK check before placing any pilot order (Muse Prompt 3 is now integrated above).
