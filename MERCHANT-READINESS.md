# Merchant readiness and observed signals

## Deployed signals
Market interest is a server-computed hourly cache, based on seven days of real DealBot data. Public rows contain product-level flags only, never accounts, session IDs, raw queries or individual actions. Search interest is country-specific and requires at least three recorded sessions. Favorites, price alerts and clicks require three distinct accounts/sessions and remain explicitly global because their existing tables do not capture country. These signals are not official Mauritian consumer statistics, verified unique people, or externally measured trends.

Home discovery and Intelligence prioritize known market coverage, then bounded interest and real price decreases, then the existing score. Unknown shipping remains unknown. Price declines compare the current original-currency price with the earliest same-currency observation available within seven days (at least an hour old). No decline is calculated from the merchant's reference/old price. New products are labelled as recently added, never as popular. Cached prices must match the displayed offer before a decline label is used. Stale cache entries older than two hours are ignored. Cache refresh is atomic and hourly, replacing only derived rows.

Weights: country search interest 20, global favorites 6, global alerts 6, global clicked sessions 3, observed decrease capped at 15, recent addition 1. Weights never incorporate affiliate commission. Editorial featured selections remain explicitly featured. The existing daily collector consumes missing-query demand independently; this change does not broaden its authorized feed scope or alter imports.

Category-view events, merchant popularity metrics and external trend APIs are NOT collected by this release. No such metric is fabricated. Additional source authorization and an official data contract are required before any adapter is enabled. Existing generic source orchestration and strict variant identity remain in use; no dummy Temu adapter is installed.

## Official integration evidence (checked 2026-09-28/29)
Temu operates an official affiliate recruitment page: https://www.temu.com/affiliate_recruit.html . Admitad also documents a Temu program: https://www.admitad.com/en-ae/blog/temu-affiliate-program/ . That historical article does not establish current Mauritius eligibility, publisher approval, product feed rights, comparison rights, or the account's actual access. The linked historical program URL redirects to the catalog. These must be checked in the account's current program terms. Temu partner APIs for sellers are not evidence of publisher catalog access.

Amazon Creators API documentation: https://affiliate-program.amazon.com/creatorsapi/docs/ . It requires the applicable Associates membership and API eligibility; the published condition includes ten qualifying sales in the trailing thirty days. No Amazon credentials, approval or data access have been verified for DealBot. Do not manufacture sales to meet this condition.

eBay: owner reports rejected application under review. No source enabled.
