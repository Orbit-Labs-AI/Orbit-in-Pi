"use strict";

// Host-neutral CommonJS source. Inject the public Web Notification constructor;
// importing this module never reads browser globals or starts host work.
const LIMITS = Object.freeze({ title: 120, body: 500, tag: 128, active: 32 });

/** @param {string} value @param {number} limit */
function boundedText(value, limit) {
  let text = "";
  let count = 0;
  for (const character of value) {
    if (count++ === limit) break;
    text += /[\u0000-\u001f\u007f-\u009f]/.test(character) ? " " : character;
  }
  return text.trim();
}

/** @typedef {{ok: false, status: string, message: string}} NotificationFailure */

/**
 * No automatic permission prompt, shell, Electron API, dialog or retry.
 * "submitted" means only that the host constructor accepted the request.
 * @param {{Notification?: typeof Notification, onError?: (failure: NotificationFailure) => void | Promise<void>}} [options]
 */
function createNotifier({ Notification: HostNotification, onError } = {}) {
  let disposed = false;
  /** @type {Set<(close?: boolean) => void>} */
  const active = new Set();

  /** @param {string} status @param {string} message @returns {NotificationFailure} */
  function failure(status, message) {
    const result = { ok: /** @type {const} */ (false), status, message };
    if (!disposed && typeof onError === "function") {
      try {
        Promise.resolve(onError(result)).catch(() => {});
      } catch {
        /* Diagnostics must not break the host. */
      }
    }
    return result;
  }

  function unavailable() {
    return failure("unsupported", "The host does not provide the public Web Notification API.");
  }

  /** @param {string} permission */
  function permissionResult(permission) {
    if (permission === "granted") return { ok: true, status: "granted" };
    if (permission === "denied") {
      return failure("permission-denied", "Notifications are denied; check the host app and OS notification settings.");
    }
    if (permission === "default") {
      return failure(
        "permission-default",
        "Notification permission has not been granted; request it from a user gesture.",
      );
    }
    return unavailable();
  }

  /**
   * Call only from an explicit user gesture. Does not send a notification.
   * Modern Promise-based requestPermission is required when permission is default.
   */
  async function requestPermission() {
    if (disposed) return failure("disposed", "The notifier has been disposed.");
    if (typeof HostNotification !== "function") return unavailable();
    try {
      let permission = HostNotification.permission;
      if (disposed) return failure("disposed", "The notifier has been disposed.");
      if (permission === "default") {
        if (typeof HostNotification.requestPermission !== "function") return unavailable();
        permission = await HostNotification.requestPermission();
      }
      if (disposed) return failure("disposed", "The notifier has been disposed.");
      return permissionResult(permission);
    } catch {
      return failure(disposed ? "disposed" : "error", "Could not request notification permission.");
    }
  }

  /**
   * @param {{title?: string, body?: string, tag?: string, onClick?: () => void | Promise<void>}} [input]
   */
  function notify(input = {}) {
    if (disposed) return failure("disposed", "The notifier has been disposed.");
    const invalid = () => failure("invalid", "Notification text must be strings and onClick must be a function.");
    if (!input || typeof input !== "object") return invalid();
    let title, body, tag;
    /** @type {typeof input.onClick} */
    let onClick;
    try {
      ({ title, body, tag, onClick } = input);
    } catch {
      return invalid();
    }
    if (
      [title, body, tag].some((value) => value !== undefined && typeof value !== "string") ||
      (onClick !== undefined && typeof onClick !== "function")
    )
      return invalid();
    if (disposed) return failure("disposed", "The notifier has been disposed.");
    if (typeof HostNotification !== "function") return unavailable();
    /** @type {((close?: boolean) => void) | undefined} */
    let release;
    try {
      const permission = HostNotification.permission;
      if (permission !== "granted") return permissionResult(permission);
      if (disposed) return failure("disposed", "The notifier has been disposed.");
      title = boundedText(title ?? "Notification", LIMITS.title) || "Notification";
      body = boundedText(body ?? "", LIMITS.body);
      tag = boundedText(tag ?? "", LIMITS.tag);
      const notification = new HostNotification(title, { body, ...(tag ? { tag } : {}) });
      let live = true;
      const cleanup = (close = false) => {
        if (!live) return;
        live = false;
        active.delete(cleanup);
        onClick = undefined;
        for (const key of /** @type {const} */ (["onclick", "onerror", "onclose"])) {
          try {
            notification[key] = null;
          } catch {
            /* Guard nonconforming hosts during cleanup. */
          }
        }
        if (close) {
          try {
            notification.close();
          } catch {
            failure("error", "Could not close the host notification.");
          }
        }
      };
      release = cleanup;
      if (disposed) {
        cleanup(true);
        return failure("disposed", "The notifier has been disposed.");
      }
      active.add(cleanup);
      notification.onclick = () => {
        if (!live || disposed) return;
        const callback = onClick;
        cleanup(true);
        if (!callback || disposed) return;
        try {
          Promise.resolve(callback()).catch(() => failure("error", "The notification click callback failed."));
        } catch {
          failure("error", "The notification click callback failed.");
        }
      };
      notification.onerror = () => {
        if (!live || disposed) return;
        cleanup(true);
        failure("error", "The notification host reported an error; check app and OS notification settings.");
      };
      notification.onclose = () => cleanup();
      // Some hosts never emit close. Bound retained callbacks and native objects.
      if (active.size > LIMITS.active) active.values().next().value?.(true);
      return { ok: true, status: "submitted", close: () => cleanup(true) };
    } catch {
      release?.(true);
      return failure("error", "Could not create the host notification; check app and OS notification settings.");
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const release of active) release(true);
    active.clear();
  }

  return { notify, requestPermission, dispose };
}

module.exports = { createNotifier, LIMITS };
