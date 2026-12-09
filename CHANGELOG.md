# Changes by Version

<!-- next version -->

## 2.0.0

- **Breaking changes** (data model):
  - Each fetch/XHR is its own trace. A click no longer parents its requests; requests and logs started during a click carry `action_id` and `action_name`, and the click span carries the same `action_id`
  - Click spans are named `click on "<name>"` from what the user saw (`data-logzio-name` override, visible text, `aria-label`, `alt`, `title`, then `data-testid`); route-change clicks keep the text name and set `target_route`
  - Click span duration runs from the click to its last activity (last request end or DOM change); the 200 ms idle wait is no longer counted. A click with no activity has duration 0 and `click.has_activity=false`, so Apdex can leave it out
  - Web vitals attributes renamed to `browser.web_vital.*` (name, value, delta, id, rating, navigation_type, numeric sub-parts)
  - `http.user_agent` is no longer sent on spans (`user_agent` is on the resource)
- Sessions continue across page loads and reloads (1.3.0 started a new session on every page load); `session_end` is sent on the next page load of an expired session
- Default session inactivity timeout is now 30 minutes (was 15)
- Resource carries `telemetry.distro.name` (`@logzio/browser`) and `telemetry.distro.version`; `telemetry.sdk.version` is OpenTelemetry's own version
- A new view starts when the path changes, or when the hash changes and is a route (`#/cart`), not an in-page anchor; a query-only change stays in the view (same rule as Datadog RUM). Each such in-app navigation (pushState, replaceState, back/forward) emits a zero-length `routeChange` span with the new view's `view.id`, `request.path` and `http.url`, plus `navigation.type`, `previous_route` and `previous_view_id`, so page views = `documentLoad` + `routeChange`
- INP and CLS are no longer lost when the page unloads: web-vitals reports them on the `visibilitychange` that follows `pagehide`, after the view ended; they are now sent in a second flush
- FCP, LCP and TTFB are filed under the hard page load they were measured on (`view.id`, `request.path`, `session.id`), even when reported after a soft navigation, and their spans start at their measured time
- INP and CLS are measured per view (as Datadog RUM does): each in-app page gets its own INP (p98 interaction) and CLS (largest session window), filed under that page's view, with `navigation_type` `soft-navigation`. An interaction is counted on the view showing when it started, even if reported after the route change. Sent again with the same `browser.web_vital.id` when the value grows; CLS is sent even when 0 (Chromium only, as before)
- Session sampling decision is stored per session instead of rolled on every page load
- Add `LogzioRUM.setUser({ id, name })` and `LogzioRUM.clearUser()`: `enduser.id` is stored with the session; a different user starts a new session
- Add `maskUrlQuery` option to mask query-string values in stored URLs
- Fetch/XHR spans with HTTP status 500 and above get error status
- `tokens.logs` defaults to `tokens.traces`
- Flush on `pagehide` instead of `beforeunload`
- Device type from UA Client Hints, then UA tokens; breakpoints 960/1280
- The SDK no longer traces its own export requests
- A failed start no longer blocks a retry of `init()`
- Remove the unused `zone.js` dependency

## 1.3.0

- **Breaking change**:
  - Web vitals are now only reported as traces (spans)
- Batch `MutationObserver` notifications with `requestAnimationFrame` to reduce DOM-churn overhead
- Add session level sampling via `SessionSampler`, which rerolls sampling decision on session renewal
- Reduce session activity writes to localStorage
- Optimize DOM interactivity checks
- Update dependencies versions

## 1.2.1

- Optimize batch export settings
  - Increase max batch size from `50` to `200` spans/logs per batch
  - Increase trace flush interval from `4s` to `15s`
  - Increase log flush interval from `1s` to `10s`
- Update dependencies versions

## 1.2.0

- Replace `ErrorTrackingInstrumentation` with OTEL's `instrumentation-web-exception`.
- Update dependencies versions

## 1.1.0

- **Breaking changes**
  - Removed metrics functunality
  - Web vitals are now only reported as logs
  - Frustration signal count metric is no longer generated

## 1.0.0

- Initial release
- Library for collecting Real user monitoring from browser applications and sending to Logzio
