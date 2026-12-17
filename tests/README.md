# Tests

Dev-only. The browser app never loads anything from this folder.

## Install (once)

Requires Node.js 18+.

```
cd C:\xampp\htdocs\paint_lab
npm install
npx playwright install chromium
```

The first command fetches Playwright. The second fetches a matching Chromium
(~150 MB). Nothing is installed globally.

## Run

```
npm test            # headless
npm run test:headed # watch the browser
```

Playwright starts its own tiny Node static server on port 5173 while tests run.
You do not need Apache for tests.

## What the tests cover (Stage 1)

- Hit testing: overlapping, hidden, zero-opacity, and moved layers.
- Click vs. drag threshold (clicking should not nudge).
- Undo / redo across every action kind.
- `.ora` save + reload giving identical layers.
- Hover + drag timing with a 4000×3000 doc and 10 layers (reported, not asserted).
