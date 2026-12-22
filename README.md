# CareerTimeline Portfolio

[**Live Demo**](https://www.hrjlhy.com/) · [Repository](https://github.com/hrjlhy123/CareerTimeline)

CareerTimeline is an interactive portfolio website for presenting my software development history, project experience, and technical growth through a WebGPU-powered timeline and a game-style project gallery.

It is designed as more than a static resume page. Visitors can browse projects by year, open live previews, view short project summaries, and interact with a custom 3D timeline.

## Overview

This site organizes my work across web development, AI-integrated systems, full-stack applications, and 3D visualization. The current version is mainly built with vanilla JavaScript, HTML, CSS, WebGPU, Node.js, WebSocket, and MongoDB, with a Vite-based frontend build workflow.

Recent updates focused on making the site more reliable across different browsers, screen ratios, and device capabilities while keeping the original interactive experience.

## Key Features

### WebGPU 3D Timeline

- Custom WebGPU timeline belt rendered in the browser.
- COLLADA `.dae` model parsing for timeline geometry.
- DOM year labels synchronized with 3D model positions.
- Scroll and hover interactions for browsing projects by year.

### Project Gallery

- Year-based project filtering.
- Animated project card stack.
- Lazy iframe loading for live demos.
- Support for multiple URLs per project.
- Picked-card mode for focusing on one selected project.
- Back button for returning to the full project list.

### Project Dashboard

- Project title, description, and live link.
- Simple metrics for Complexity, Ownership, and Impact.
- Dashboard updates when hovering project list items or cards.
- Tape-based pinning for locking a selected project summary.

### Compatibility and Accessibility

- Regular visits on phones and in browsers without graphics acceleration use the legacy portfolio page by default.
- Shared project links open in the current gallery, with a simplified project list when WebGPU is unavailable.
- Layout adjustments for 16:9, 16:10, 4:3, and iPad-like screen ratios.
- Keyboard support for major interactions, including Enter, Space, and Escape.
- Improved focus styles, ARIA states, and reduced-motion handling.

### Visual Effects

- Liquid-style project list hover effect.
- Timeline-colored ripple transition.
- Project card deal-in animation.
- Pointer-based lighting on timeline labels and dashboard elements.
- Title click firework effect.
- Floating contact bubbles as an easter egg.
- Background reveal effect after idle interaction.

## Tech Stack

### Frontend

- HTML5
- CSS3
- Vanilla JavaScript ES modules
- WebGPU / WGSL
- Vite
- `gl-matrix`

### Backend

- Node.js
- Express.js
- `ws` WebSocket server
- MongoDB / MongoDB Atlas
- `dotenv`
- CORS

### Deployment

- Ubuntu server
- Nginx reverse proxy
- Vite production build
- Node.js backend process

## Project Structure

```text
CareerTimeline/
├── index.html              # Main page structure
├── index.css               # Main visual design and responsive styles
├── 3D_model.js             # WebGPU timeline rendering
├── interaction.js          # UI interaction, project cards, dashboard, WebSocket client
├── read_dae.js             # COLLADA .dae parser
├── server.js               # Express + WebSocket + MongoDB backend
├── vite.config.mjs         # Vite configuration
├── package.json            # Scripts and dependencies
├── resources/              # Images, icons, models, and visual assets
├── tools/                  # Helper utilities
└── *.wgsl                  # WebGPU shader files
```

## Data Model

### `projects` collection

```json
{
  "year": 2024,
  "name": "AI Grader",
  "URLs": [
    "https://example.com/demo"
  ]
}
```

### `dashboards` collection

Dashboard records are matched by `dashboardKey`:

```text
year::project name
```

Example:

```json
{
  "dashboardKey": "2024::AI Grader",
  "description": "An AI-assisted short-answer grading system using OCR, LLMs, and a full-stack dashboard.",
  "complexity": 88,
  "ownership": 92,
  "impact": 85
}
```

## Environment Variables

Create a `.env` file for the backend:

```env
MONGODB_URI=mongodb+srv://your-user:your-password@your-cluster.mongodb.net/
MONGODB_DB=careerTimeline
MONGODB_COLLECTION=projects
MONGODB_DASHBOARD_COLLECTION=dashboards
ANALYTICS_ADMIN_PASSWORD=your-private-admin-password
PORT=3000
```

## Local Development

Install dependencies:

```bash
npm install
```

Start the frontend and backend together:

```bash
npm start
```

Open `http://127.0.0.1:3000` for the gallery or `/analytics.html` on the same
port for the admin page. Vite reads the HTML and frontend modules from the
project directory and reloads the page when they change. Browser navigation to
these pages on `localhost` redirects to `127.0.0.1` so the gallery has its own
origin for local development.

To run Vite on a separate port while the backend is running:

```bash
npm run dev
```

Build the frontend:

```bash
npm run build
```

Preview the production build:

```bash
npm run preview
```

The separate Vite development and preview servers forward `/ws` to the Node
backend on the configured `PORT` (default `3000`). If the backend runs elsewhere, set
`BACKEND_WS_TARGET` to its HTTP or HTTPS origin before starting Vite. The built
frontend uses the same host as the page, so the deployed reverse proxy must
forward `/ws`.

Run the project's tests with `npm test`.

To test the production gallery in Chromium, run
`npx playwright install chromium --only-shell` once, then `npm run test:browser`.
The browser checks build into a temporary directory and use a local fixture
server, so they do not need MongoDB or a running development server. They cover
WebGPU rendering and wheel navigation, the simplified gallery without WebGPU,
shared project links on mobile and without graphics acceleration, and analytics
tracking, admin sign-in, visitor filtering, blocking, and confirmed history deletion.

## Timeline Year Range

Edit `timeline.config.js` to change the inclusive year range used by the frontend
navigation and the backend year validation:

```js
export const TIMELINE_CONFIG = Object.freeze({
    startYear: 2016,
    endYear: 2026,
});
```

The timeline reuses the existing nine 3D panels. Scrolling past `endYear` continues
at `startYear`; scrolling backward past `startYear` continues at `endYear`. The
range can contain more or fewer than nine years without editing the `.dae` model.
The first view centers the year before `endYear` when the range spans multiple
years. For 2016–2026, the three front panels show 2024, 2025, and 2026.
Years keep the original repeating color palette. A year with no MongoDB projects
has no project entries; changing the range does not create database records.

After changing the configuration, refresh the frontend (Vite normally reloads it
automatically) and restart `npm start` so the backend uses the same range. For a
production deployment, rebuild the frontend with `npm run build` and restart the
backend with `npm run start:production`. Both endpoints must be integer years from 1 to 9999, with
`startYear <= endYear`.

## Visit Analytics

Set `ANALYTICS_ADMIN_PASSWORD` in the backend's private `.env` file and restart
the backend to enable login. Open `/analytics.html` after building the frontend.
The existing `/ws` proxy also forwards the analytics requests to Node.js.

The dashboard shows the last 24 hourly buckets, 30 daily buckets, 12 weekly buckets,
or 12 monthly buckets, including the current bucket. The time zone defaults to the
browser's system setting, and an explicit choice is saved in the browser. Daily,
weekly, and monthly buckets and visitor timestamps use the selected time zone.
Weeks begin on Monday. Hourly reports use UTC hour boundaries, displayed in
the selected time zone. The two summary cards default to the current interval.
**Summary period** lists the actual dates and times in the report.
The current interval shows how far it had progressed when the data was loaded.
Choose **All** to report activity from December 4, 2026 at 8:00 AM New York time
onward. All counts each recorded IP once for visits and once per project for
views, and includes the corrected legacy counts without IP attribution. The
chart spans the selected summary interval, or starts at the cutoff under
**All**. It shows 5-minute points within an
hour, hourly points within a day, and daily points within a week or month. The
project ranking covers the report range.

Site visits count each public IP once per selected interval. Repeated homepage
loads in the same interval contribute one visit to the trend and total.
`analyticsHourly` stores new site visits by hashed IP and UTC minute. It also
stores earlier aggregate counts without IP information. Reports include those
recorded counts, and both kinds of records are retained for about 400 days.

Project views count once per public IP and project in each selected interval.
Opening a project in a different hour adds another view to the Hourly report.
The Daily report counts one view if both opens fall on the same local day.
Each interval uses the source from its first view. Projects opened from the
gallery use `hrjlhy.com`, even when the homepage has a campaign tag. Pinning a
project from the gallery sets its URL source to `hrjlhy.com` for future loads.
Shared project links use their own `utm_source` value, then the referrer domain,
then Direct. To identify direct project views from your résumé, use a link like
`/?year=2026&project=example&utm_source=resume`.

Outbound project links from the gallery carry `utm_source=hrjlhy.com`. Direct
arrivals on separately hosted project pages require analytics on those pages.
Views without stored source information show as Unknown.

Browsing in a browser signed into the analytics admin is excluded from tracking.
For exclusion while signed out, use **My IP exclusions** in the admin page or
edit the `ips` array in the `analyticsSettings` document with `_id: "ownerIps"`.
Use **Exclude current IP** or **Remove current IP exclusion** to update the
detected address from the dashboard.
The array accepts multiple public IPv4 and IPv6 addresses. Direct MongoDB edits
can take up to ten seconds to appear. Adding an IP hides its attributable
history from totals, charts, Top projects, the visitor list and the map.
Removing it restores previously recorded activity. Visits and project views
made while an owner IP was excluded were never recorded.

Use **Crawler/Bot Exclusion** to manage the default Google and Bing crawler
ranges, the seven suspected automation addresses, and any public IPs you add.
Restore an IP or a range to include its traffic in reports again. Exclusions
apply to the report totals, chart, project ranking, visitor list, and map. The
rules are saved in `analyticsSettings` under `crawlerExclusions`, and visit
history is retained. Older site visit totals use retained history to identify
excluded loads. Older project counters without an IP remain in reports.

The admin page lists public visitor IPs by homepage visits. Search by IP, city,
or country and filter by time and allowed/blocked status. The map shows
approximate locations for those same filters on Esri World Imagery. The map uses
Esri's public tile endpoint without local credentials and falls back to Natural
Earth when the satellite overview is unavailable. Use the map controls to zoom,
then drag or use the arrow keys to pan. Only signed-in administrators can read,
delete, or change access for these records.

Device categories are inferred from the browser's request headers. Active time
estimates how long CareerTimeline is visible, with updates every 15 seconds and
when possible on leaving the page. The IP list shows measured time for the
selected period and the last visit within it. Visits without a measurement show
an unknown duration. Source / Entry shows the referring hostname and the homepage or
shared project from that same last visit. An unavailable referrer appears as Direct.
Visits recorded before this feature have no entry information.

Hover over a visitor row or select its IP address to open Visit history. The bars
show visit counts in real time intervals for the selected period and time zone.
The list starts with total measured active time grouped by entry for the selected
period. Select a bar to inspect individual visits in that interval, or click
empty space in the panel to return to entry totals. Visits with identical start
times have separate rows. Select a visit to see its entry and the time spent on
the homepage, in a desktop year's project menu, or in an opened project preview.
Page timing is collected for new visits only.
Older visits still show their recorded totals and entry information. A project
opened in a separate tab does not report time from that tab back to CareerTimeline.

MongoDB stores individual page loads in `analyticsVisitorHistory` until an
administrator deletes them. Delete one IP's history from its row or remove all
visits older than 1 year, 3 months, 1 month, 2 weeks, 1 week, 3 days, or 1 day.
Month and year cutoffs follow the UTC calendar. The block list and report totals
are stored separately from this history.

The server resolves city and country locally using [DB-IP City Lite](https://db-ip.com/db/download/ip-to-city-lite).
GitHub Actions checks for a current copy on deployment. To download it on a
local machine, run `npm run geoip:update` and restart the backend. The database
is stored in the ignored `.analytics` directory. You can set
`ANALYTICS_GEOIP_DB` to use a different local City MMDB file. The IP list and
access controls are available when the geolocation database is absent.

### Contact submissions

Visitors can leave one email address or phone number through the drawing's
mail slot, a title bubble, or a timed invitation. The first invitation appears
after 40 seconds of visible gallery time. Invitations then repeat every
40 seconds on desktop and every 20 seconds on mobile.
The form submits on blur or Enter. Escape cancels.
A successful submission stops the reminders until the next page load.

Each group of three invitations presents three different prompts in random
order. Merging two distinct prompts reveals a new question and action for
that pair. Combining all three reveals “Did we just click?” with a prismatic
rim. Repeated types do not count twice. Later merges preserve the final
prompt and film.

Every fifth title click releases a short-lived firework bubble. These
bubbles drift and rebound alongside timed invitations across three depth
planes. Smaller bubbles rise faster. Only timed invitations can merge.
Each merge attempt has a 10–20% chance of success based on the pair's
average size. Once four or more invitations have joined, mobile bubbles use
the diameter derived from their combined volume, capped at 90% of the page
width. Desktop bubbles multiply that diameter by `(count / 3) ** 0.15`,
capped at 90% of the viewport height. The multiplier never changes the
volume carried into later merges.

Each timed invitation checks for a burst every 25 seconds of active motion.
The chance rises linearly over two minutes, then stays at the maximum for
that row. Reaching the diameter cap takes precedence over the merged count.
A merge restarts the clock. Interaction pauses the bubble, and reduced
motion keeps the bubbles stationary.

| Invitations combined | Initial chance | Chance after two minutes |
| --- | ---: | ---: |
| 1–3 | 10% | 20% |
| 4–6 | 5% | 10% |
| 7–10 | 2% | 5% |
| 11–20 | 1% | 2% |
| 21 or more | 0.5% | 1% |
| At the diameter cap (4 or more) | 0.2% | 0.5% |

The server saves the contact, client IP when available, and submission time
in `analyticsContacts`. Contact requests are independent of visit filters and
IP exclusions. After signing in, use **Contact submissions** at the bottom of
`/analytics.html` to review or permanently delete individual records.
Deleting visit history leaves contact submissions intact.

## Production Notes

A typical deployment setup is:

1. Build the frontend with Vite.
2. Serve the generated `dist` folder through Nginx.
3. Run `npm run start:production` as the backend process.
4. Proxy `/ws` from Nginx to the Node.js backend.

Example WebSocket proxy block:

```nginx
location /ws {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;

    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-CareerTimeline-Client-IP $remote_addr;

    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
}
```

### Enable visitor IPs and site blocking on Nginx

Inside the HTTPS server block for CareerTimeline, add the
`X-CareerTimeline-Client-IP` header shown above to the existing `location /ws`.
Nginx overwrites the header with the connecting IP. Add
`auth_request /_careertimeline_access;` inside the existing CareerTimeline
`location /` so Nginx checks access before serving the static site. Add these
two sibling locations inside the same HTTPS server block:

```nginx
location = /_careertimeline_access {
    internal;
    proxy_pass http://127.0.0.1:3000/ws/analytics/access;
    proxy_pass_request_body off;
    proxy_set_header Content-Length "";
    proxy_set_header X-CareerTimeline-Client-IP $remote_addr;
    proxy_connect_timeout 1s;
    proxy_read_timeout 2s;
    proxy_intercept_errors on;
    error_page 404 500 502 503 504 = /_careertimeline_access_unavailable;
}

location = /_careertimeline_access_unavailable {
    internal;
    return 204;
}
```

Run `sudo nginx -t && sudo systemctl reload nginx`. Set
`ANALYTICS_TRUST_NGINX=true` in the server's private `.env` and restart
CareerTimeline. Use this flag with the header-overwriting configuration above.
When enabled, the production backend listens on loopback and accepts the header
only from loopback connections. A blocked IP receives HTTP 403 on new site
requests and project WebSocket connections. The static page stays available
during brief backend outages such as a deployment restart.

## Recent Updates

Recent work focused on:

- Vite build workflow.
- Project dashboard and card interactions.
- Lazy iframe loading and iframe performance.
- Responsive layout adjustments.
- WebGPU / no-WebGPU compatibility handling.
- Mobile and low-graphics fallback behavior.
- Keyboard and accessibility improvements.
- Visual refinements such as firework, ripple, hover, and lighting effects.

## Current Status

CareerTimeline is an actively evolving personal portfolio project. The current version prioritizes originality, interaction design, and technical experimentation while gradually improving maintainability and compatibility.

## Future Improvements

- Split large JavaScript files into smaller modules.
- Add clearer project filters and categories.
- Improve fallback previews for live demos.
- Continue improving accessibility and small-screen behavior.
- Consider moving toward a cleaner component-based structure.

## Author

**Jack Hao**

Full-stack / front-end developer focused on AI-integrated systems, WebGPU-based visualization, real-time browser applications, and data-rich user interfaces.
