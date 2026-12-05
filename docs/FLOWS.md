# User flows

One rule: quick things are buttons, complex things go to the agent.

## Phone (Telegram)

| Goal | Taps | Path |
| --- | ---: | --- |
| Check a time | 3 + one per half hour | day -> room -> tick half hours -> `Confirm` |
| Another building | +1 | tap its tab |
| My bookings | 1 | `My bookings` |

Commands: `/day` and `/bookings`. Anything else shows the day picker. No step needs typing or a model.

- One picture per building, one row per room, one cell per half hour from 07:00 to 22:00. Green is free,
  red is booked, grey is closed, yellow could not be read.
- Half hours work as on RBS: the whole day on one screen, tap to tick, tap again to untick. `✖` is booked
  and `–` is closed; neither can be ticked.
- Rooms are labelled with their level, taken from the RBS code (`E6-04-05-DR303` is `L4 DR303`).
- Your remaining allowance, in minutes, is read from RBS with the day and shown while you tick. Going over it
  removes `Confirm`.
- `Confirm` asks RBS's own rule check, the one its page runs before its confirmation box. It saves nothing.
  An answer the bot does not recognise is never shown as allowed.
### Rules seen on real RBS (5 Dec 2026, discussion rooms)

| Choice | RBS's rule check said |
| --- | --- |
| More minutes than your credits (240 seen) | refused, `CheckQuota` |
| Half hours that are not next to each other | allowed |
| Leaving a lone 30 minutes before someone's booking | allowed |

The check also has answers for a gap between bookings, notice period, maximum number of bookings (5 seen)
and safety certificate. Because it accepted a lone 30-minute gap, the bot only **warns** about that.
RBS could still refuse at the final booking step, which has not been observed.

## Laptop

| Goal | Use |
| --- | --- |
| Several slots ("Mon, Wed, Fri 2-4pm, 6 people") | Agent -> one `rbs_plan_bookings` call (up to 10) |
| One quick search | `rbs find` |

## Anything built later

Call the server API. Never open RBS yourself: the server's queue is the only lock.

`POST /v1/{status,login,logout,find,schedule,overview,check,bookings,plan}` with `Authorization: Bearer <token>` and a JSON body.

## Failure screens

| Condition | What the user is told |
| --- | --- |
| Nothing could be checked | "Does NOT mean they are all booked" |
| Some rooms unread | Results, marked incomplete |
| Sign-in blocked | Fix on the server; no retry button |
| RBS or server down | Use the website |
| Server machine off | Nothing: the bot cannot reply |

## Booking (Telegram only)

After `Confirm` says RBS allows it: tap the number of people, then `Book · Study discussion` or
`Book · Project meeting`. That tap makes a real booking.

1. One unbroken block per booking.
2. The `Book` button works once and expires after 5 minutes.
3. Inside the server's lock: RBS rule check, permission, confirmation step, then save. Anything unexpected
   before the save (a conflict, a supporter, a purpose category) stops it.
4. The save is sent at most once and never retried.
5. `BOOKED` is shown only when the booking appears in your bookings list. Otherwise the bot says it could not
   confirm and tells you to check.
6. Booking needs a second token (`book-token` in the data folder, or `RBS_BOOK_TOKEN`). Only the bot sends it;
   the agent and command line cannot book.

A real booking from the bot was reported `BOOKED` on 5 Dec 2026. Cancelling is not built: use the website.
