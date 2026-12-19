'use strict';
class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
const bad = (msg, extra) => new HttpError(400, msg, extra);
const forbidden = (msg = 'Keine Berechtigung.') => new HttpError(403, msg);
const notFound = (msg = 'Nicht gefunden.') => new HttpError(404, msg);
const conflict = (msg, extra) => new HttpError(409, msg, extra);
module.exports = { HttpError, bad, forbidden, notFound, conflict };
