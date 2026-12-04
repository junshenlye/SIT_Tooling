# User flows

One rule: quick things are buttons, complex things go to the agent.

## Phone (Telegram)

| Goal | Taps | Path |
| --- | ---: | --- |
| Room right now | 1 | `Free now` -> list of rooms free for the next hour |
| Room later | 5 | `Find` -> day -> start -> length -> people -> rooms |
| Check a room | +1 | tap a room -> its free half hours -> `Book in RBS` |
| My bookings | 1 | `My bookings` |

"Now" means from the next half hour. No step needs typing or a model.

## Laptop

| Goal | Use |
| --- | --- |
| Several slots ("Mon, Wed, Fri 2-4pm, 6 people") | Agent -> one `rbs_plan_bookings` call (up to 10) |
| One quick search | `rbs find` |

## Anything built later

Call the server API. Never open RBS yourself: the server's queue is the only lock.

`POST /v1/{status,login,logout,find,schedule,bookings,plan}` with `Authorization: Bearer <token>` and a JSON body.

## Failure screens

| Condition | What the user is told |
| --- | --- |
| Nothing could be checked | "Does NOT mean they are all booked" |
| Some rooms unread | Results, marked incomplete |
| Sign-in blocked | Fix on the server; no retry button |
| RBS or server down | Use the website |
| Server machine off | Nothing: the bot cannot reply |

## Booking (not built)

The requests RBS uses to book have not been observed. Record them once:

    cd RBS        # with the server stopped
    npm run capture-booking

Then booking should follow these rules:

1. **Prepare, then confirm.** Prepare returns one room, time and a single-use ID that expires in minutes.
2. **A person confirms** with a button. The agent can prepare but not confirm, which needs a second token.
3. **Re-check inside the lock** immediately before booking.
4. **Never retry a booking.** If the outcome is unclear, say so and check the bookings list.
5. **Report success only** once the booking appears in that list.
6. The existing read tasks are repeated after re-login; a booking must not go through that path.

## Day overview

Phone: **Day overview** (or `/day`), pick a day, get one picture of every bookable discussion room from 07:00
to 22:00. Green is free, red is booked, grey is closed, yellow could not be read. It is a snapshot: the time
it was read is printed on it. Booking still happens on the RBS website.
