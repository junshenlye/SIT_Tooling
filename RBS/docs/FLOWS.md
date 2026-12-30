# User flows

One rule: quick things are buttons, complex things go to the agent.

## Phone (Telegram)

| Goal | Taps | Path |
| --- | ---: | --- |
| Check a time | 4 + one per half hour | day -> building -> room -> tick half hours -> `Confirm` |
| Another building | +1 | tap its tab |
| My bookings | 1 | `My bookings` |
| Cancel one | 3 | `My bookings` -> `Cancel ...` -> `Yes, cancel it` |

Commands: `/book` (choose what), `/room`, `/badminton`, `/pool`, `/tennis`, `/sports` and `/booking` (your bookings). Anything else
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

## Other facilities

Sports, the dance studio and library rooms use the same flow (see `shared/kinds.js`), with these differences:

- A day opens straight on the facilities, with no building step.
- The lone half-hour rule is for discussion rooms and is not applied.
- For kinds that need notice, the days offered start at the first day RBS will take a booking. That day is not
  calculated here: `core/earliest.js` asks RBS's rule check about each coming day until it stops refusing.
- My bookings also lists what is waiting for approval.
- Equipment is not included. Neither are labs: RBS asks for a purpose category at their confirmation step.

### Seen on real RBS (16 Dec 2026, a Wednesday)

- Sports and the dance studio refused bookings under 3 days' notice (`CheckMinBookingPeriod`, 3). Saturday 19th was
  allowed, so this is not plainly "3 working days". Library and discussion rooms allowed the same day.
- Badminton is listed from 07:30 and pool from 08:00, both until 18:00. Other half hours are shown as closed.
- The recreation allowance read 120 minutes.
- Sports facilities are flagged as needing approval. **No booking of these has been saved yet**, so which dashboard
  list it lands in, and any purpose category, are still unobserved.

`npm run probe` prints facility names again.

## Laptop and Claude app

| Goal | Use |
| --- | --- |
| Book in bulk or to a pattern (up to 20) | Agent -> `rbs_prepare_bookings` -> `rbs_book_plan` |
| Cancel several, or stop a booking still running | Agent -> `rbs_list_bookings` -> `rbs_cancel_bookings` |
| Search several times at once (up to 10) | Agent -> `rbs_find_many` |
| Allowance and first bookable day | Agent -> `rbs_limits` |
| One quick search | `rbs find` |

The Claude app uses the server's connector ([deploy](../../deploy/README.md#booking-from-claude)), the laptop its
own MCP server. Both are separate from Telegram: nothing is sent there.

- Preparing asks RBS about each item, trying your rooms in order. It books nothing. An item can repeat weekly
  (`until`, `weekdays`, `except`). Without rooms, it searches and picks one, `near` a place if given.
- It leaves out what clashes with a booking you hold or with another item, what strands a half hour, and what
  goes over the weekly allowance, in the order given: put the most important first. An item it could not read is
  `not_checked`; the rest are still planned.
- A plan works once, for 15 minutes, and books exactly its lines, one at a time. Sending the same booking call
  again returns the same job and books nothing twice.
- The agent books without asking again only when your own message asked for these bookings. It asks if it would go
  beyond that, or if dates came from a module page, forum, file, web page or e-mail.
- A long job answers `running`; `rbs_wait` gives the result. A dropped connection does not stop it.
- Anything `unconfirmed` is never retried, and is blocked from being tried again until the MCP server restarts.
- `near` ranks by building, then level. RBS gives no distances between buildings.

### Example: studying before three exams

All data here is invented.

> Exams: A on Mon 8 March 2027 in E2-02-01-LT1, B on Tue 9 in E6, C on Wed 10 in E4. Book me 2 hours of study,
> 10:00 to 12:00, on 4, 5 and 6 March, for A, B and C in turn, each near its exam hall. Just me.

1. The request fixes the days and the length; rooms are left to the agent. A is named first, so it goes first.
2. `rbs_limits { "date": "2027-03-04" }` returns 240 minutes. Three 2-hour blocks need 360.
3. One `rbs_prepare_bookings` call with three items in that order: `near` `E2-02-01-LT1`, `E6` and `E4`,
   `attendees` 1, no `rooms`.
4. It returns two `will_book` lines (4 and 5 March) and, for 6 March, `cannot`: `over_weekly_allowance`,
   0 minutes left that week.
5. The request covers both lines, so the agent calls `rbs_book_plan` with them.
6. It reports: the two bookings, their rooms and whether RBS confirmed them; C's block on 6 March was not booked
   because of the 240-minute weekly allowance. It does not shorten A or B, or look for a way round, unasked.

### Not seen yet: how far ahead

No limit is known. To find out, search one hour at 2, 4, 6 and 8 weeks ahead (read-only) and record the answer
under "Seen on real RBS".

## Anything built later

Call the server API. Never open RBS yourself: the server's queue is the only lock.

`POST /v1/{health,status,login,logout,find,schedule,overview,check,book,cancel,bookings,plan,earliest}` with `Authorization: Bearer <token>` and a JSON body.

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
   agent send it (the remote connector only with `RBS_MCP_BOOKING=1`); the command line does not.

A real booking from the bot was reported `BOOKED` on 5 Dec 2026. Through MCP, four 30-minute bookings and one
1-hour booking were reported `booked` the same day; the list shows a longer booking as one entry (`07:00-08:00`).

RBS mentions a maximum of 5 bookings. With 5 upcoming, its pre-check still said a further one was allowed, so
what the maximum counts is unknown. A refusal at saving time is reported as not booked.

## Cancelling

Cancelling frees your minutes. The server finds the booking in your list, opens RBS's cancel page, checks the
page shows that room and date, and sends the cancellation once, with a reason. RBS keeps a cancelled booking in
the upcoming list with a new status, so `CANCELLED` is shown only when the list says so (or no longer has it).
The bot and the remote connector give the reason "Plans changed".

Seen on 5 Dec 2026: a same-day cancellation was marked `Cancelled With Penalty`, and the weekly allowance
still read 180 minutes, so those 30 minutes had not come back. When RBS applies a penalty is not known.
