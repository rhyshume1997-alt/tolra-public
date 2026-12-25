# Tolra speed work: report

25 December 2026. Branch `claude/performance`, from `3da598ba`. Not merged, not deployed. No database change.

**Verdict: READY WITH CONDITIONS** (the conditions are at the end).

## The short version
- On a phone, a page's first opening is about a third faster (middle page: 36% less time). A page you go back to is also about a third faster (32%).
- A tap in the menu usually shows a response in under 50 ms on a phone (72 ms at worst). Before, the slowest page usually took 417 ms.
- Opening a job on a phone went from 2.1 s to 0.8 s. Closing it went from 0.7 s to 0.07 s.
- Showing "All" on the Job Board on a phone went from 8.6 s of a frozen screen to 0.1 s.
- The money on screen is the same: on two normal-sized made-up companies, every page compared matches the old version word for word.

**What these numbers are.** Everything was measured on a test computer with made-up data, old and new in turns, and the middle value is shown. The page tables are 5 runs of each version. Opening records is 4 goes each, the very large company 2 runs, and long use and many people at once 1 run each. The phone is a pretend one: small screen, a processor 4 times slower, 4 Mbit/s and 100 ms delay. The live site and a real phone were not measured, so the size of the gain there is a prediction. Real times will differ.

## Page by page (milliseconds until the page's own records show)
"Requests" and "KB" are for the phone visit.

### First visit
| Page | Phone before | Phone now | Change | Desktop before | Desktop now | Change | Requests before | now | KB before | now |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Dashboard | 585 | 426 | -27% | 198 | 84 | -57% | 78 | 41 | 236 | 141 |
| Business Numbers | 636 | 655 | +3% | 162 | 146 | -10% | 15 | 13 | 56 | 55 |
| Quotes | 1245 | 926 | -26% | 276 | 246 | -11% | 27 | 19 | 146 | 110 |
| Job Board | 2687 | 1576 | -41% | 540 | 468 | -13% | 46 | 45 | 344 | 211 |
| Invoices | 1832 | 1228 | -33% | 323 | 262 | -19% | 19 | 33 | 189 | 189 |
| Machine Schedule | 1616 | 943 | -42% | 284 | 185 | -35% | 17 | 16 | 280 | 112 |
| Time | 662 | 403 | -39% | 147 | 97 | -34% | 27 | 17 | 11 | 7 |
| Approval | 435 | 238 | -45% | 327 | 332 | +1% | 13 | 13 | 6 | 6 |
| Purchase Orders | 7854 | 706 | -91% | 7173 | 128 | -98% | 12 | 13 | 77 | 78 |
| Delivery Notes | 961 | 870 | -9% | 180 | 151 | -16% | 27 | 10 | 254 | 145 |
| Customers | 828 | 598 | -28% | 204 | 110 | -46% | 35 | 27 | 173 | 167 |
| Suppliers | 519 | 418 | -19% | 117 | 88 | -25% | 4 | 5 | 7 | 7 |
| RFQ | 843 | 442 | -48% | 398 | 104 | -74% | 15 | 9 | 7 | 5 |
| Sales Orders | 658 | 327 | -50% | 377 | 78 | -79% | 9 | 7 | 3 | 0 |

### Going back to a page
Most pages show the records kept from the last visit first, marked as updating, and then check them against the database. (Suppliers has no such mark, but Edit and Delete wait for the check.) This table is the moment records show.

| Page | Phone before | Phone now | Change | Desktop before | Desktop now | Change | Requests before | now | KB before | now |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Dashboard | 687 | 533 | -23% | 203 | 83 | -59% | 79 | 42 | 237 | 141 |
| Business Numbers | 610 | 288 | -53% | 127 | 52 | -59% | 11 | 6 | 54 | 53 |
| Quotes | 713 | 379 | -47% | 95 | 64 | -32% | 13 | 12 | 144 | 110 |
| Job Board | 2025 | 660 | -67% | 210 | 109 | -48% | 31 | 23 | 342 | 160 |
| Invoices | 1302 | 766 | -41% | 122 | 83 | -32% | 15 | 14 | 187 | 187 |
| Machine Schedule | 563 | 399 | -29% | 56 | 56 | -1% | 14 | 13 | 278 | 110 |
| Time | 496 | 324 | -35% | 113 | 80 | -29% | 19 | 11 | 8 | 4 |
| Approval | 178 | 170 | -4% | 30 | 31 | +4% | 10 | 10 | 4 | 5 |
| Purchase Orders | 456 | 380 | -17% | 60 | 51 | -16% | 9 | 6 | 74 | 76 |
| Delivery Notes | 549 | 408 | -26% | 62 | 56 | -10% | 25 | 7 | 252 | 143 |
| Customers | 695 | 242 | -65% | 126 | 49 | -61% | 34 | 25 | 171 | 165 |
| Suppliers | 777 | 292 | -62% | 80 | 37 | -54% | 3 | 3 | 5 | 5 |
| RFQ | 522 | 420 | -20% | 49 | 47 | -5% | 11 | 10 | 5 | 5 |
| Sales Orders | 193 | 150 | -22% | 29 | 28 | -2% | 6 | 5 | 1 | 0 |

And this is when the check is in, on a phone:

| Page (phone) | Records show, before | now | Checked, before | now |
|---|---:|---:|---:|---:|
| Dashboard | 687 | 533 | 687 | 533 |
| Business Numbers | 610 | 288 | 610 | 574 |
| Quotes | 713 | 379 | 1573 | 1132 |
| Job Board | 2025 | 660 | 5250 | 2348 |
| Invoices | 1302 | 766 | 2411 | 1766 |
| Machine Schedule | 563 | 399 | 1694 | 1040 |
| Time | 496 | 324 | 496 | 324 |
| Approval | 178 | 170 | 532 | 614 |
| Purchase Orders | 456 | 380 | 7980 | 838 |
| Delivery Notes | 549 | 408 | 1469 | 989 |
| Customers | 695 | 242 | 695 | 920 |
| Suppliers | 777 | 292 | 777 | 292 |
| RFQ | 522 | 420 | 824 | 680 |
| Sales Orders | 193 | 150 | 367 | 332 |

The made-up companies have no sales orders, so that page was timed empty. The old Customers page did not say it was still checking, so its "checked" time looks better than it really was.

### Signing in
| Page | Phone before | Phone now | Change | Desktop before | Desktop now | Change | Requests before | now | KB before | now |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Dashboard | 4761 | 3191 | -33% | 2634 | 2006 | -24% | 168 | 106 | 275 | 183 |

### Refreshing the page in the browser
| Page | Phone before | Phone now | Change | Desktop before | Desktop now | Change | Requests before | now | KB before | now |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Dashboard | 2424 | 1418 | -42% | 1077 | 486 | -55% | 151 | 110 | 239 | 144 |
| Business Numbers | 1266 | 1293 | +2% | 457 | 429 | -6% | 77 | 68 | 58 | 56 |
| Job Board | 3319 | 2002 | -40% | 932 | 678 | -27% | 120 | 112 | 349 | 212 |
| Invoices | 2283 | 1762 | -23% | 675 | 559 | -17% | 92 | 102 | 191 | 190 |

### Opening and using records (phone, then desktop)
| What | Phone before | Phone now | Desktop before | Desktop now |
|---|---:|---:|---:|---:|
| Open a job | 2115 | 794 | 660 | 306 |
| Close a job | 737 | 70 | 173 | 30 |
| Open "machines for a job" | 2032 | 243 | 544 | 135 |
| Open a quote | 802 | 404 | 280 | 191 |
| Open an invoice | 1228 | 623 | 345 | 219 |
| Job Board: show All | 8642 | 98 | 2430 | 79 |
| Job Board: show Archived | 6715 | 108 | 1744 | 58 |
| Job Board: tick everything | 3390 | 72 | 958 | 85 |
| Quotes: show All | 487 | 94 | 99 | 34 |
| Invoices: show All | 344 | 68 | 69 | 28 |

## The ten biggest causes, and what was done
1. **The Job Board drew every job at once.** It now draws 100, a few first and then the rest, with "Show more" and "Show all". Search, totals and export still cover the complete list.
2. **Very long questions were refused.** With a few hundred linked jobs, Purchase Orders asked for all of them in one address, was refused, and tried again for 7 seconds. Ids now go in groups of 100. **This only happens once about 300 orders are linked to jobs**, so a company without that many will not see the 7 second saving in the table.
3. **Every list asked one extra question that always came back empty,** and waited for the answer. That is gone. Long groups of ids now go 3 or 4 together, not one after another.
4. **Going back to a page did too much again.** The main lists were already kept. Business Numbers, the Inbox and the week's times are now kept too, and fewer rows are drawn and fewer questions asked on each return.
5. **A menu tap on a phone showed nothing until the server answered,** because the menu closed and took its highlight with it. The bar at the top now shows the new page's name and a thin moving line at once.
6. **Opening a job asked for the same things several times** and drew every part before showing any. It now asks once and draws the top first.
7. **The Dashboard asked for too much, some of it twice.** Requests after signing in went from 168 to 106.
8. **Every page downloaded code it did not need.** See below.
9. **Some lists, mostly on the Dashboard, were asked for in an order that made the database do needless work** as the number of companies grows. They are now asked for newest first.
10. **The page jumped while loading.** On desktop the Dashboard's movement score at sign-in went from 0.42 to 0.00 (under 0.1 is good).

## Code downloaded on a first visit (KB, compressed)
| Page | Before | Now |
|---|---:|---:|
| Sign-in | 415 | 252 |
| Choose a view | 409 | 294 |
| Dashboard | 588 | 450 |
| Business Numbers | 531 | 393 |
| Revenue | 543 | 384 |
| Settings | 491 | 436 |
| Invoices | 566 | 526 |
| Purchase Orders | 533 | 504 |
| Quotes | 564 | 554 |
| Job Board | 598 | 598 |
| Customers | 468 | 469 |
| Approval | 446 | 449 |

## Left open for a long time
Eight laps of nine pages, then left alone, then returned to.
- **A lap on the phone:** about 15.5 s before, 9.8 s now. **On desktop:** 3.6 s before, 3.1 s now.
- **Left on the Job Board for 75 seconds:** 12 to 18 requests before, 4 now.
- **Returning to the Job Board after being away:** 15 requests before, 7 now. On the phone it settled in 320 ms, before 2287 ms.
- **Memory:** no improvement. Both versions use about 30 to 36 MB, the new one up to 5 MB more at its highest, and neither keeps growing.

## Large companies and many people
**A made-up company with 100,000 jobs, quotes and invoices (desktop, 2 runs each)**

| Page | Desktop before | Desktop now | Change | Requests before | now | KB before | now |
|---|---:|---:|---:|---:|---:|---:|---:|
| Dashboard | 199 | 87 | -56% | 289 | 132 | 5629 | 3312 |
| Business Numbers | 686 | 588 | -14% | 83 | 79 | 1075 | 1037 |
| Quotes | 1662 | 1594 | -4% | 30 | 32 | 2176 | 1519 |
| Job Board | 5596 | 2037 | -64% | 61 | 72 | 3913 | 2278 |
| Invoices | 9400 | 1662 | -82% | 37 | 43 | 2631 | 2634 |
| Machine Schedule | 2202 | 1361 | -38% | 33 | 32 | 3843 | 1622 |
| Time | 365 | 116 | -68% | 30 | 17 | 91 | 47 |
| Approval | 328 | 45 | -86% | 11 | 12 | 4 | 4 |
| Purchase Orders | 7333 | 981 | -87% | 14 | 30 | 104 | 1996 |
| Delivery Notes | 1779 | 1565 | -12% | 430 | 28 | 5753 | 3285 |
| Customers | 937 | 702 | -25% | 109 | 105 | 2706 | 2788 |
| Suppliers | 136 | 74 | -46% | 2 | 2 | 16 | 16 |
| RFQ | 422 | 121 | -71% | 11 | 9 | 21 | 20 |
| Sales Orders | 76 | 87 | +14% | 6 | 7 | 1 | 0 |

**Many people at once.** This is a replay of the questions the pages ask, the old way and the new way, straight to the test database on a shared computer. It is not the two versions of the app, and it is one run of each. Here 1 person in 20 works in the very large company:

| People at once | Middle, before | Middle, now | Slowest 1 in 20, before | Slowest 1 in 20, now |
|---:|---:|---:|---:|---:|
| 25 | 39 | 14 | 311 | 146 |
| 50 | 277 | 24 | 2554 | 669 |
| 100 | 1450 | 34 | 4816 | 1259 |

With only small companies the gain is small until about 100 people (middle 306 to 19 ms). At 25 people one run of the new way was slower on Quotes (about 130 ms, against 30). Both ways ask Quotes the same questions, and three repeats gave the same time for both (32 to 34 ms). It is the "declined lines" question, which the database sometimes answers the slow way; the first proposed index would stop that.

Quotes, invoices, jobs, sales orders, RFQs, delivery notes and purchase orders stop at the newest 20,000 records and say so. Machine Schedule and Customers also stop at 20,000 but don't say so, as before. `DATABASE_GROWTH.md` has more on how the database copes.

## What was checked
| Check | Result |
|---|---|
| Unit tests on the final code | 13,940 pass, 0 fail, 4 skipped |
| Browser tests, full run (just before the last small fix) | 764 pass, 6 fail, 3 skipped, 10 not run |
| Those 6 | 5 also fail on the old version. The password one needed a certain port and passes with it. The 6th, a tablet losing its signal, pointed to a small slip made by this work. It is fixed, and the test passes on the final code |
| Browser tests for jobs and offline, repeated on the final code | 202 pass, 2 fail and 7 not run, both fails also on the old version |
| Database tests that use changed code | 67 pass |
| Type check, code style, bundle check | pass |

- **Money:** every page was opened in both versions with the same data. Two normal companies: no difference in any word or figure on the 14 pages with records (Sales Orders was empty, and 4 pages are switched off there). The very large company: no money figure changed, but the new version shows things the old one left out (see "Differences you may notice").
- **Company separation:** 24,927 answers holding 3.56 million rows were checked in this run with up to 100 people at work. None came from another company.
- **Offline:** changing a job with no signal, restarting the browser and reconnecting sends each change once. One small slip made by this work was found and fixed: a job sheet could show a moment before its offline copy was saved.
- **Not touched:** `middleware.ts`, the database files and the company switches.
- **Same rules, some changed code:** the rules for signing in, permissions and sending e-mail are the same, and a person still has to press Send. Some of the code that checks them now asks its questions together or in groups (for example `lib/server/auth.ts`), so look at that part first in a release review.

## Differences you may notice
- The Job Board, Purchase Orders, Delivery Notes, Sales Orders and RFQ now show 100 records with "Show more" and "Show all", as Quotes, Invoices, Customers and Suppliers already did.
- **The tick box at the top of Purchase Orders, Delivery Notes and Sales Orders now ticks only the rows on screen.** "Select all" still takes every row that matches.
- Your filters, tab, search and dates are still set when you come back to a list, for up to 30 minutes. Before, they were cleared.
- Purchase Orders and Suppliers used to read only the first 1,000 records without saying so. They now read them all (Purchase Orders up to 20,000), so a company with more than that will see higher counts.
- Kept customer rows can't be used until the check is in.
- Marking more than 100 purchase orders or delivery notes at once now goes in groups of 100. If the connection drops part way, some are changed and some are not.
- In a very large company some Dashboard counts and the "Ready to issue" line on invoices failed to load. They now load.

## What is still slow or not as good
- **The goal for going back to a page on a phone (150 ms) was missed by every page with records.** Approval, Customers, Business Numbers and Suppliers are under 300 ms. The Job Board (660) and Invoices (766) are the slowest.
- **First visit on a phone, goal 1 second:** met by all but the Job Board (1.6 s) and Invoices (1.2 s).
- **No better than before:** Business Numbers first visit and refresh on a phone (2 to 3% slower, within the normal spread) and Approval on desktop. Going back to the Job Board on a phone still freezes the screen for about 0.6 s while it is checked.
- **Slightly worse:** Invoices asks for more at a first visit or refresh (first visit 33 requests, before 19; refresh 102, before 92) because its lines come in parts, though it shows sooner. The very first visit to Settings on a new phone can jump once by one line (score 0.22, before 0) while the lettering loads. Customers moves a little more on a first phone visit (0.07, before 0.02, still good). In a company with many thousands of orders, Purchase Orders now downloads about 2 MB each visit (before 0.1 MB) because it reads them all. The very large company was not timed on a phone.
- **Unchanged in very large companies:** Quotes still jumps while loading (0.21).
- One tap still takes over 200 ms on a phone: going back to "Open" on the Job Board (about 0.3 s, before 1.4 s).

## Not tested
- A real iPhone or tablet, and the live site.
- The checks that run on GitHub, because the branch has not been pushed.
- Reports, Revenue, supplier bills and the NCR register with real contents side by side: they are switched off in the made-up companies. Their own tests pass.
- 8 browser tests for connecting Xero and Microsoft: their set-up runs out of time here on both versions.
- 3 e-mail schedule tests, one of them about company separation: the test before them fails here on both versions over the wording "GMT", so they never start.
- Sales Orders with records in it, for speed and side by side.
- The rest of the database tests: no database file changed.

## Risks
- It is a big change: about 380 files. The commits belong together and were tested together, so release all or none.
- Kept lists are the most delicate part. They were reviewed three times and have their own tests.

## Needs a decision later
- Four sets of database changes in `proposed-sql/`. None is applied and none is needed at today's size.
- No change to the live site's settings is needed.

## How to undo it
There is no database change, so going back is only a matter of putting the last version live again in Vercel, or reverting the merge. Nothing needs cleaning up on anyone's device.

## Release advice: READY WITH CONDITIONS
1. Push the branch and let the checks on GitHub pass.
2. Try it for ten minutes on a real iPhone: menu, a job, a quote, an invoice, then lock the phone and come back.
3. Release at a calm time, with the last version ready to put back.
