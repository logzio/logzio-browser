/* Session attributes */
export const ATTR_SESSION_ID = 'session.id';
export const ATTR_VIEW_ID = 'view.id';

/* User context attributes */
export const ATTR_USER_CONTEXT = 'user.context';
export const ATTR_CUSTOM_ATTRIBUTES = 'custom.attributes';

/* User interaction attributes */
export const ATTR_TARGET_ARIA_LABEL = 'target_aria_label';
export const ATTR_TARGET_TEXT = 'target_text';
export const ATTR_TARGET_NAME_SOURCE = 'target_name_source';
export const ATTR_TARGET_ROUTE = 'target_route'; // route a click navigated to (SPA)
/* routeChange span: start of a view after an in-app navigation */
export const ATTR_NAVIGATION_TYPE = 'navigation.type'; // push | replace | pop
export const ATTR_PREVIOUS_ROUTE = 'previous_route';
export const ATTR_PREVIOUS_VIEW_ID = 'previous_view_id';
export const ATTR_ACTION_PENDING_REQUESTS_TIMED_OUT = 'pending_requests_timed_out';
export const ATTR_CLICK_HAS_ACTIVITY = 'click.has_activity'; // false: nothing happened, skip in Apdex
/* Links a click and the requests/logs it caused (each request keeps its own trace) */
export const ATTR_ACTION_ID = 'action_id';
export const ATTR_ACTION_NAME = 'action_name';

/* URL request path attributes */
export const ATTR_REQUEST_PATH = 'request.path';

/* Web Vitals attributes (OTel browser.web_vital event semantic conventions) */
export const ATTR_WEB_VITAL_NAME = 'browser.web_vital.name';
export const ATTR_WEB_VITAL_VALUE = 'browser.web_vital.value';
export const ATTR_WEB_VITAL_DELTA = 'browser.web_vital.delta';
export const ATTR_WEB_VITAL_RATING = 'browser.web_vital.rating';
export const ATTR_WEB_VITAL_ID = 'browser.web_vital.id';
export const ATTR_WEB_VITAL_NAVIGATION_TYPE = 'browser.web_vital.navigation_type';

/* End user (OTel client-side semantic conventions; name is a Logz.io extension) */
export const ATTR_ENDUSER_ID = 'enduser.id';
export const ATTR_ENDUSER_NAME = 'enduser.name';

/* Marks all RUM data, so APM service metrics can exclude or include it */
export const ATTR_RUM = 'rum';

/* Frustration attributes */
export const ATTR_FRUSTRATION_TYPE = 'frustration.type';
export const ATTR_FRUSTRATION_DEAD_CLICK = 'frustration.dead_click';
export const ATTR_FRUSTRATION_RAGE_CLICK = 'frustration.rage_click';
export const ATTR_FRUSTRATION_HEAVY_LOAD = 'frustration.heavy_load';
export const ATTR_FRUSTRATION_ERROR_CLICK = 'frustration.error_click';
export const ATTR_FRUSTRATION_RAGE_CLICKS_COUNT = 'frustration.rage_clicks_count';

/* Frustration types */
export const enum FrustrationType {
  RAGE_CLICK = 'rage_click',
  HEAVY_LOAD = 'heavy_load',
  ERROR_CLICK = 'error_click',
  DEAD_CLICK = 'dead_click',
}

/* Console attributes */
export const ATTR_CONSOLE_STACK_TRACE = 'console.stack_trace';

/* Environment attributes - Static (Resource level) */
export const ATTR_BROWSER_NAME = 'browser.name';
export const ATTR_BROWSER_VERSION = 'browser.version';
// Kept as `user_agent`, not semconv `user_agent.original`: indices that already hold a scalar
// `user_agent` reject the dotted name (mapping conflict, the record is not indexed).
export const ATTR_USER_AGENT = 'user_agent'; // Full user agent string
export const ATTR_OS_NAME = 'os.name';
export const ATTR_OS_VERSION = 'os.version';
export const ATTR_DEVICE_TYPE = 'device.type';
export const ATTR_DEVICE_SCREEN_WIDTH = 'device.screen.width';
export const ATTR_DEVICE_SCREEN_HEIGHT = 'device.screen.height';
export const ATTR_USER_LANGUAGE = 'user.language';
export const ATTR_USER_TIMEZONE = 'user.timezone';

/* Device types */
export const enum DeviceType {
  MOBILE = 'Mobile',
  TABLET = 'Tablet',
  DESKTOP = 'Desktop',
}

/* Common span names */
export const enum SpanName {
  RUNTIME_EXCEPTION = 'runtime.exception',
  APP_EXCEPTION = 'app.exception',
  RUM_EXCEPTION = 'rum.exception',
  NAVIGATION = 'Navigation',
  CLICK = 'click',
  ROUTE_CHANGE = 'routeChange', // start of a view after an in-app navigation
}
