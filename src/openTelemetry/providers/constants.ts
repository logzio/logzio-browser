// Small, frequent batches stay under the browser's 64 KB keepalive budget, so a batch
// sent while the tab closes still arrives.
export const MAX_BULK_SIZE = 50; // spans/logs per batch
export const MAX_LOG_WAIT_MS = 5_000; // 5 seconds
export const MAX_SPAN_WAIT_MS = 5_000; // 5 seconds
export const MAX_SAMPLING_PERCENTAGE = 100;
export const MIN_SAMPLING_PERCENTAGE = 0;
export const LOGZIO_REGION_HEADER = 'LOGZIO-REGION';
export const AUTHORIZATION_HEADER = 'Authorization';
export const LOGZIO_DATA_TYPE_HEADER = 'LOGZIO-DATA-TYPE';
