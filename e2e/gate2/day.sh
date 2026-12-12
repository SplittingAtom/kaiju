# shellcheck shell=bash
# UTC day boundaries for Gate 2's daily-budget steps (KOBE-980): a member's daily token budget and
# its ledger (`model_spend_daily`) are keyed by the UTC day, so a step that sets the budget from
# today's spend and then reads the spend again fails if it straddles midnight (the second read
# starts from zero). Such a step waits the boundary out first.

# Seconds from <epoch> to the next UTC midnight (86400 at midnight itself).
secs_to_utc_midnight() { echo $((86400 - $1 % 86400)); }

# How long to wait before a step that needs <margin> seconds inside one UTC day, starting at
# <epoch>: 0 when the day has room, else until 5 seconds past midnight.
utc_day_wait() {
  local left
  left=$(secs_to_utc_midnight "$1")
  if ((left <= $2)); then echo $((left + 5)); else echo 0; fi
}
