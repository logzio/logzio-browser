# Logz.io Real User Monitoring

[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](https://opensource.org/licenses/Apache-2.0)
[![npm](https://img.shields.io/npm/v/@logzio/browser)](https://www.npmjs.com/package/@logzio/browser)

> [!IMPORTANT]
> `LogzioRUM` is still in **beta** phase, breaking changes may be introduced.

This package wraps [OpenTelemetry JavaScript for web](https://opentelemetry.io/) and provides a simple API to collect and send real user monitoring data to Logz.io.

## Table of content

- [Setup](#setup)
  - [Configuration options](#configuration-options)
  - [Dynamic attributes inject](#dynamically-inject-attributes)
  - [Correlate with Backend Traces](#correlate-browser-traces-with-backend-traces)
- [Collected Data](#collected-data)
- [Changelog](./CHANGELOG.md)
- [Contributing](./CONTRIBUTING.md)

## Setup

Install the dependency:

```shell
npm install @logzio/browser
```

Call `LogzioRUM.init()` to initialize the RUM client. This should be done as early as possible in your application lifecycle.

```javascript
import { LogzioRUM } from '@logzio/browser';

LogzioRUM.init({
  region: <<LOGZIO_REGION_CODE>>,
  tokens: {
    traces: <<LOGZIO_TRACES_TOKEN>>,
    logs: <<LOGZIO_LOGS_TOKEN>>, // Optional: a separate logs account. Defaults to the traces token (tracing account).
  },
  endpoint: {
    url: "<<LOGZIO_RUM_URL>>",
  },
  service: {
    name: <<SERVICE_NAME>>,        // Optional
    version: <<SERVICE_VERSION>>,  // Optional
  },
  customAttributes: {
    //// Optional, extra fields to be sent with each event
    //// Note: For signed-in user (id and name), use LogzioRUM.setUser() instead.
    //// example:
    // "user.role": user.role,
    // "tenant.id": tenant.id,

    // recommended: add env field (prod, dev, staging...)
    env_id: "prod"
  },
});
```

### Configuration Options

| Parameter Name                             | Description                                                                                                                                                                               | Required/Optional | Default                     |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | --------------------------- |
| region                                     | The Logz.io account region code (e.g., `us`, `eu`, `au`, `uk`, `ca`)                                                                                                                      | Required          | `us`                        |
| tokens.traces                              | The Logz.io traces shipping token                                                                                                                                                         | Required          | -                           |
| tokens.logs                                | A separate Logz.io logs shipping token. When not set, logs (errors, console, view events) are sent with the traces token, to the tracing account next to the session's spans.             | Optional          | `tokens.traces`             |
| endpoint.url                               | Endpoint URL to send the collected data to in OTLP.                                                                                                                                       | Required          | -                           |
| endpoint.addSuffix                         | Whether to append data type suffixes (`/traces`, `/logs`) to the endpoint URL.                                                                                                            | Optional          | `false`                     |
| service.name                               | The name of the service being monitored.                                                                                                                                                  | Optional          | `""`                        |
| service.version                            | The version of the service being monitored.                                                                                                                                               | Optional          | `""`                        |
| session.maxDurationMs                      | The maximum duration of a session in ms.                                                                                                                                                  | Optional          | `4 * 60 * 60 * 1000` (`4h`) |
| session.timeoutMs                          | If a user is inactive for this duration, the session will end.                                                                                                                            | Optional          | `30 * 60 * 1000` (`30m`)    |
| enable.userActions                         | Enable user actions tracking.                                                                                                                                                             | Optional          | `true`                      |
| enable.navigation                          | Enables SPA route change detection and treats them as new views.                                                                                                                          | Optional          | `true`                      |
| enable.documentLoad                        | Enables the initial page load span.                                                                                                                                                       | Optional          | `true`                      |
| enable.resourceLoad                        | Enable resource loading tracking such as XHR, fetch, scripts, images.                                                                                                                     | Optional          | `true`                      |
| enable.errorTracking                       | Enable exceptions tracking.                                                                                                                                                               | Optional          | `true`                      |
| enable.frustrationDetection                | Enable frustration detection such as rage clicks, dead clicks and heavy load times. Frustration signals will be marked on trace spans.                                                    | Optional          | `true`                      |
| enable.webVitals                           | Enable web vitals tracking (FCP, LCP, CLS, INP, TTFB). Web vitals will be emitted as trace spans.                                                                                         | Optional          | `true`                      |
| enable.viewEvents                          | Enable view end log event which contains the duration to indicate the current session state.                                                                                              | Optional          | `false`                     |
| enable.consoleLogs                         | Enable console logs tracking. If turned off, no console logs will be sent.                                                                                                                | Optional          | `false`                     |
| environmentData.collectOS                  | Enable collection of user operating system name, version and type information.                                                                                                            | Optional          | `true`                      |
| environmentData.collectBrowser             | Enable collection of user browser name, version and engine                                                                                                                                | Optional          | `true`                      |
| environmentData.collectDevice              | Enable collection of user device type and screen dimensions                                                                                                                               | Optional          | `true`                      |
| environmentData.collectLanguage            | Enable collection of user language and timezone                                                                                                                                           | Optional          | `true`                      |
| customAttributes                           | Extra fields containing data to be sent with each event. (such as user context)                                                                                                           | Optional          | `{}`                        |
| propagateTraceHeaderCorsUrls               | A list of Backend URLs to propagate the trace header to.                                                                                                                                  | Optional          | `[]`                        |
| samplingRate                               | Percentage of sessions sampled. Decided once per session (kept across page loads and tabs); applies to spans and logs.                                                                    | Optional          | `100`(%)                    |
| maskUrlQuery                               | Mask query-string values in every stored URL (`?order=***`): `true` for all params, or a list of param names. The real request is not changed. Paths and console messages are not masked. | Optional          | `false`                     |
| frustrationThresholds.rageClickCount       | The number of clicks within `rageClickIntervalMs` to consider a click as a rage click.                                                                                                    | Optional          | `3`                         |
| frustrationThresholds.rageClickIntervalMs  | The time interval in milliseconds to consider for rage clicks.                                                                                                                            | Optional          | `1000` (`1s`)               |
| frustrationThresholds.heavyLoadThresholdMs | The time in milliseconds to consider a page load as heavy.                                                                                                                                | Optional          | `2000` (`2s`)               |
| logLevel                                   | The log level of the RUM library.                                                                                                                                                         | Optional          | `'info'`                    |

<!-- prettier-ignore-start -->

### Dynamically inject attributes
You can dynamically inject attributes that will be added to all data generated by the library by using the `LogzioRUM.setAttributes()` method.
This allows you to add or update attributes at runtime, which can be useful for capturing user-specific data or application state.

```javascript
LogzioRUM.setAttributes({
  ...LogzioRUM.getAttributes(),
  theme: 'dark',
});
```

> [!NOTE]
> Please note that the `LogzioRUM.setAttributes()` method will override any existing attributes.

### Identify the user
Call `LogzioRUM.setUser()` after sign-in to find a user's sessions later. It adds `enduser.id` (and `enduser.name` if given) to all future spans and logs. Nothing else about the user is collected. Call `LogzioRUM.clearUser()` on sign-out. `setAttributes()` does not remove the user.

- The ID is stored in `localStorage` together with the session, so it survives a reload or the next page load of the same session. It is removed on `clearUser()` and when the session ends.
- The name is kept in memory only: pass it again on each page load if you want it.
- A different user signing in on the same browser session starts a new session, also after a sign-out and a page load (only a hash of the previous ID is kept for this, until the session ends).

```javascript
LogzioRUM.setUser({ id: 'u-12345', name: 'Dana' });
// on sign-out
LogzioRUM.clearUser();
```

### Name and mask clicks
Click spans are named from what the user saw, for example `click on "Orders overview"`. The name comes from, in order: the `data-logzio-name` attribute (on the element or an ancestor, an explicit override), the label of a submit/button/reset input, the element's visible text, `aria-label`, the `alt` of an image inside it, `title`, then `data-testid` as a last fallback. Names are cut at 100 characters (plus `…`). Values typed into inputs, selects and textareas are never read.

```html
<button data-logzio-name="Place order">🛒</button>   <!-- override the name -->
<div data-logzio-mask>…customer name…</div>          <!-- clicks inside: name <tag>, no text or aria-label -->
```

### Correlate Browser Traces with Backend Traces
To correlate browser traces with backend traces, you need to follow the below steps, to ensure that the `traceparent` header is sent with requests to your backend services.

#### Step 1
Configure the `propagateTraceHeaderCorsUrls` option with the URLs of your backend services.  This will ensure that the `traceparent` header is sent with requests to these services.
```javascript
LogzioRUM.init({
  // ... other options
  propagateTraceHeaderCorsUrls: [
    'https://api.example.com', 
    'https://backend.example.com'
  ]
});
```

#### Step 2
The `traceparent` header is not CORS-safelisted, so you need to configure your backend to accept it and use it in your backend tracing implementation.

<!-- prettier-ignore-end -->

## Collected Data

### Data model

This is the contract RUM screens build on. Changes to the SDK internals (including a future move to the upstream OpenTelemetry browser SDK) must keep it.

**Spans** (tracing account):

| Record              | Span name                                                                                                                                                                                                                                                                                                                                                                            | Key attributes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Page load           | `documentLoad`, with `documentFetch` and one `resourceFetch` child per image/CSS/font/script                                                                                                                                                                                                                                                                                         | resource timing events                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Route change        | `routeChange` (zero duration, its own trace): start of a view after an in-app navigation (pushState, replaceState, back/forward) to a new path or a new hash route (`#/cart`). A query-only change or an in-page anchor (`#reviews`) is not a new view. Page views = `documentLoad` + `routeChange`                                                                                  | `view.id`, `session.id`, `request.path` and `http.url` of the new page, `navigation.type` (`push`, `replace`, `pop`), `previous_route`, `previous_view_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Click (user action) | `click on "<text>"` (or `click` when nothing readable), also when the click changed the route                                                                                                                                                                                                                                                                                        | `action_id` (links the click to its requests and logs), `target_text`, `target_name_source`, `target_route` (SPA route change linked to the click), `target_aria_label`, `target_element`, `target_xpath`, `event_type`, `http.url` (page where the click happened), `frustration.*`, `pending_requests_timed_out`, `click.has_activity` (false: nothing happened; duration 0). Duration runs from the click to its last activity                                                                                                                                                                                                                                                  |
| API call            | `HTTP GET` etc. (fetch/XHR). **Its own trace** (browser request → backend, via `traceparent` to listed backends). A call that starts while a click is open is linked to it by `action_id`/`action_name` (the latest open click; it stays open up to 10 s waiting for its calls). A 5xx response sets the span status to error; 4xx stays OK on the span (`http.status_code` has it). | `http.*`, `action_id`, `action_name`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Web vital           | `LCP`, `INP`, `CLS`, `FCP`, `TTFB` (zero duration, never a child of a click)                                                                                                                                                                                                                                                                                                         | `browser.web_vital.name/value/delta/id/rating/navigation_type`, plus `browser.web_vital.<name>.*` sub-parts (LCP: `target`, `url`, `time_to_first_byte`, `resource_load_delay`, `resource_load_duration`, `element_render_delay`; INP: `target`, `interaction_type`, `input_delay`, `processing_duration`, `presentation_delay`; CLS: `target`, `largest_shift_value`; FCP: `time_to_first_byte`, `first_byte_to_fcp`; TTFB: `waiting_duration`, `cache_duration`, `dns_duration`, `connection_duration`, `request_duration`). `name` is lowercase (`lcp`), the span name uppercase. A vital re-emitted after the tab becomes visible again keeps its `id`; use the latest per id. |

**Logs** (tracing account by default, see `tokens.logs`): JS errors (`exception.*`), console messages (if `enable.consoleLogs`), `view_start`/`view_end`/`session_end` (if `enable.viewEvents`; `session_end` of a session that expired with no tab open is sent on the next page load, best effort). Logs written during a click carry its `action_id`/`action_name`.

**On every span and log:** `session.id`, `view.id`, `request.path`, custom attributes, `enduser.id`/`enduser.name` when set.

**Resource (once per batch):** `rum=true`; `service.name`, `service.version` when configured; `user_agent`, `browser.*`, `os.*`, `device.type`, `device.screen.*`, `user.language`, `user.timezone` per the `environmentData` flags (all on by default).

**Session:** one visit across page loads and tabs. It ends after `session.timeoutMs` of inactivity (default 30 min) or `session.maxDurationMs` (default 4 h); a reload or the next page continues it.

**Sampling:** `samplingRate` is per session and applies to spans and logs alike.

### Web Vitals (Traces)

When `enable.webVitals` is set to `true`, the SDK collects and emits the following web vitals as trace spans. They are emitted when the view ends and when the page is hidden, so the last page's vitals are not lost when the tab closes. FCP, LCP and TTFB belong to the full page load. INP and CLS are measured per view, so each in-app page of a single-page app gets its own; a value sent again for the same view keeps its `browser.web_vital.id`, and the latest one counts.

| Metric                              | Description                                        | Unit             |
| ----------------------------------- | -------------------------------------------------- | ---------------- |
| **FCP** (First Contentful Paint)    | Time to first visible paint                        | ms               |
| **LCP** (Largest Contentful Paint)  | Time until the largest visible element renders     | ms               |
| **CLS** (Cumulative Layout Shift)   | Visual stability while the view was shown          | score (unitless) |
| **INP** (Interaction to Next Paint) | Slowest response to an interaction during the view | ms               |
| **TTFB** (Time to First Byte)       | Time from navigation start to first byte received  | ms               |

Each web vital span includes the attribution sub-parts listed in the data model above.

### Frustration Signals (Traces)

When `enable.frustrationDetection` is set to `true`, the SDK detects and marks spans with frustration attributes:

| Frustration Type | Description                                                                                                                                                            |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dead Click       | User clicks on an element that triggers no DOM change, form activity or API call shortly after the click (not counted when the page hides or unloads during the click) |
| Rage Click       | Multiple rapid clicks on the same element (configurable threshold)                                                                                                     |
| Error Click      | Click followed immediately by an error                                                                                                                                 |
| Heavy Load       | Page or navigation load exceeds threshold (configurable)                                                                                                               |

## Changelog

Please see [CHANGELOG.md](./CHANGELOG.md) for the latest changes.

## Contributing

Please see [CONTRIBUTING.md](./CONTRIBUTING.md) ❤️
