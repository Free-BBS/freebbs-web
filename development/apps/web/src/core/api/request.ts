// Import the same deadline/cancellation implementation used by the main site.
import '../../../../../../public/shell/request-runtime.js';
export type { RequestOptions } from '../../../../../../public/shell/request-runtime.js';

export const requestRuntime = globalThis.freeBbsRequests;
