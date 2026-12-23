# Budget

A small monthly budget app for two phones. One person edits, the other only looks.
Plain HTML, CSS and JavaScript, with no build step.

**This repository holds only the app. Never put budget data or keys in it.**
The budget is one file, `budget.json`, in the private repository `wam090/budget-data`, whose name
is set at the top of `app.js`. The app reads the file fresh from GitHub every time it opens, and an
open Viewer screen looks for changes every 10 seconds.

## Set up a phone

1. Open the app's address in Safari, tap Share, then Add to Home Screen.
2. Open it from the new icon. Enter that phone's key and choose the role.

Enter a key only in the Home Screen app. In a normal browser, every page under the same
`github.io` address can read what the app stores.

## Keys

Two fine-grained GitHub keys, both limited to the data repository:

| Phone  | Contents permission |
| ------ | ------------------- |
| Editor | Read and write      |
| Viewer | Read-only           |

Keys expire, and the app then says "key rejected". Create a new key with the same settings,
tap "Sign out of this device" on that phone, and enter the new key.

## New month

"New month" (Editor only) clears the expenses and keeps the categories, their budgets and the Total.
Past months are not kept in the app. If you ever need one, open the history of `budget.json` in the
data repository: the newest entry called "Update December 2026" is how December ended.

## Data format

```json
{
  "month": "2026-12",
  "total": 12000,
  "cats": [
    { "name": "Groceries", "budget": 2500, "items": [{ "name": "Weekly shop", "amount": 640.5 }] }
  ]
}
```

A file without `month` still loads, as December 2026.

A category's budget is optional, and 0 means none is set. The app then shows only what was spent,
and the category never turns red.
