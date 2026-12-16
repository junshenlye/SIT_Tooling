# User flows

One rule: quick things are buttons, complex things go to the agent.

## Phone (Telegram)

| Goal | Taps | Path |
| --- | ---: | --- |
| Check a time | 4 + one per half hour | day -> building -> room -> tick half hours -> `Confirm` |
| Another building | +1 | tap its tab |
| My bookings | 1 | `My bookings` |
| Cancel one | 3 | `My bookings` -> `Cancel ...` -> `Yes, cancel it` |

Commands: `/book` (choose what), `/room`, `/badminton`, `/pool` and `/booking` (your bookings). Anything else
shows the menu. Choosing what to book is one tap before the day. No step needs typing or a model.

- One picture per building, one row per room, one cell per half hour from 07:00 to 22:00. Green is free,
  red is booked, grey is closed, yellow could not be read.
- A day opens on one tall picture of every building, about 20 seconds to read. Picking a building then uses
  the same reading. After 2 minutes, only the building you pick is read again.
- Half hours work as on RBS: the whole day on one screen, tap to tick, tap again to untick. `✖` is booked
  and `–` is closed; neither can be ticked.
- Rooms are labelled with their level, taken from the RBS code (`E6-04-05-DR303` is `L4 DR303`).
- Your remaining allowance, in minutes, is read from RBS with the day and shown while you tick. Going over it
  removes `Confirm`.
- A choice leaving a lone free half hour next to it removes `Confirm`.
- `Confirm` asks RBS's own rule check, the one its page runs before its confirmation box. It saves nothing.
  An answer the bot does not recognise is never shown as allowed.
### Rules seen on real RBS (5 Dec 2026, discussion rooms)

| Choice | RBS's rule check said |
| --- | --- |
| More minutes than your credits (240 seen) | refused, `CheckQuota` |
| Half hours that are not next to each other | allowed |
| Leaving a lone 30 minutes before someone's booking | allowed |

The check also has answers for a gap between bookings, notice period, maximum number of bookings (5 seen)
and safety certificate. It accepted a lone 30-minute gap, so **the server refuses that itself**, for the bot
and the agent alike. The start and end of the day, and closed half hours, do not count as the other side of a gap.
RBS could still refuse at the final booking step, which has not been observed.

## Recreation

Badminton courts and pool tables use the same flow, with these differences:

- 21 days are offered, because these usually need some working days of notice. RBS's rule check decides how many.
- A day opens straight on the courts or tables, with no building step.
- The lone half-hour rule is for discussion rooms and is not applied.

### Seen on real RBS (16 Dec 2026)

- Both are in the resource type `Sports & Recreational`: `E5-04-002 Badminton Court 4` to `12` (4 people each) and
  `E5-04-007 Cue Zone Pool 3`, `4`, `6`, `7`.
- RBS lists badminton from 07:30 and pool from 08:00, both until 18:00. Other half hours are shown as closed.
- The rule check refused anything under 3 working days ahead (`CheckMinBookingPeriod`, 3) and allowed later days.
- The allowance read 120 minutes.
- Both are flagged as needing approval. **No recreation booking has been saved yet**, so the confirmation step,
  any purpose category it asks for, and which dashboard tab the booking lands in are still unobserved.

`npm run probe` prints the facilities again; `RBS_BADMINTON_TYPE`, `RBS_BADMINTON_SEARCH`, `RBS_POOL_TYPE` and
`RBS_POOL_SEARCH` override the names.

## Laptop

| Goal | Use |
| --- | --- |
| Book in bulk or to a pattern (up to 20) | Agent -> `rbs_prepare_bookings` -> you say yes -> `rbs_book_plan` |
| Cancel several | Agent -> `rbs_list_bookings` -> you say yes -> `rbs_cancel_bookings` |
| Search several times at once (up to 10) | Agent -> `rbs_find_many` |
| One quick search | `rbs find` |

The agent session is separate from Telegram: you approve in that session, nothing is sent to your phone.

- Preparing asks RBS about each item, trying your rooms in order. It books nothing.
- It leaves out what clashes with a booking you hold or with another item, what strands a half hour, and what
  goes over the weekly allowance. That allowance (240 minutes seen, counted Monday to Sunday here) means a
  month of sessions is at most about 4 hours a week. RBS has the last word and may still refuse.
- A plan works once, for 15 minutes, and books exactly the lines you were shown, one at a time.

## Anything built later

Call the server API. Never open RBS yourself: the server's queue is the only lock.

`POST /v1/{status,login,logout,find,schedule,overview,check,book,cancel,bookings,plan}` with `Authorization: Bearer <token>` and a JSON body.

## Failure screens

| Condition | What the user is told |
| --- | --- |
| Nothing could be checked | "Does NOT mean they are all booked" |
| Some rooms unread | Results, marked incomplete |
| Sign-in blocked | Fix on the server; no retry button |
| RBS or server down | Use the website |
| Server machine off | Nothing: the bot cannot reply |

## Booking

In Telegram, after `Confirm` says RBS allows it: tap the number of people, then `Book · Study discussion` or
`Book · Project meeting`. That tap makes a real booking.

1. One unbroken block per booking.
2. The `Book` button works once and expires after 5 minutes.
3. Inside the server's lock: RBS rule check, permission, confirmation step, then save. Anything unexpected
   before the save (a conflict, a supporter, a purpose category) stops it.
4. The save is sent at most once and never retried.
5. `BOOKED` is shown only when the booking appears in your bookings list. Otherwise the bot says it could not
   confirm and tells you to check.
6. Booking and cancelling need a second token (`book-token` in the data folder, or `RBS_BOOK_TOKEN`). The bot and the
   agent send it; the command line does not.

A real booking from the bot was reported `BOOKED` on 5 Dec 2026. Through MCP, four 30-minute bookings and one
1-hour booking were reported `booked` the same day; the list shows a longer booking as one entry (`07:00-08:00`).

RBS mentions a maximum of 5 bookings. With 5 upcoming, its pre-check still said a further one was allowed, so
what the maximum counts is unknown. A refusal at saving time is reported as not booked.

## Cancelling

Cancelling frees your minutes. The server finds the booking in your list, opens RBS's cancel page, checks the
page shows that room and date, and sends the cancellation once, with a reason. RBS keeps a cancelled booking in
the upcoming list with a new status, so `CANCELLED` is shown only when the list says so (or no longer has it).
The bot gives the reason "Plans changed".

Seen on 5 Dec 2026: a same-day cancellation was marked `Cancelled With Penalty`, and the weekly allowance
still read 180 minutes, so those 30 minutes had not come back. When RBS applies a penalty is not known.
