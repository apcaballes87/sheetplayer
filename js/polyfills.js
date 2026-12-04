// Small copies of new browser functions. Old Android WebViews (before Chrome 122) lack them, and the PDF reader needs them.
// oldWebView is true when this phone is that old. The PDF reader then runs on the main thread, where these copies work.
export const oldWebView = !Promise.withResolvers || typeof Iterator === 'undefined';
if (!Promise.withResolvers) {
  Promise.withResolvers = function () { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
}
if (!Promise.try) {
  Promise.try = function (fn, ...args) { return new Promise((res) => res(fn(...args))); };
}
