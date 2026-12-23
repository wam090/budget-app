# Household budget

A small, single-page budget app for iPhone. It stores one `budget.json` file in a separate private GitHub repository and uses the GitHub Contents API directly from the browser. No build step, dependencies, or Actions are needed.

## Set up each device

Open the app and enter the data repository as `owner/name`, a GitHub key, and the device's role. These settings are saved only in that device's local storage. The first connection checks that the repository exists; if `budget.json` is not there yet, the app starts with an empty budget and an Editor's first save creates it.

Create separate keys for each person. Give the Editor a key that can read and write repository contents. Give the Viewer a **read-only key**. The role setting only hides editing controls in the app; it is not an access-control boundary. A Viewer key with write permission can still write to the repository.

The data file contains a nonnegative numeric `total` and a `cats` array. Each category has a `name`, a nonnegative numeric `budget`, and an `items` array. Each item has a `name` and a nonnegative numeric `amount`.

## Publish

Serve the repository's main branch from its root or a subfolder with GitHub Pages. All app and manifest asset paths are relative. Configure Pages and repository access yourself; the app does not create or change repository settings.
