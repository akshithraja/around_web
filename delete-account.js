// Delete-account form: verify the phone number by SMS, then schedule or cancel
// deletion. The server does the deciding; this page only asks.
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import {
  initializeAuth, inMemoryPersistence, connectAuthEmulator, RecaptchaVerifier,
  signInWithPhoneNumber, signOut,
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import {
  getFunctions, httpsCallable, connectFunctionsEmulator,
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-functions.js";

// Web app settings from each Firebase console. These are public identifiers,
// not secrets. While one is null the form stays hidden on that site and the
// page offers the app and email routes only.
const PROD = {
  apiKey: "AIzaSyCJ7C7Pt5CMQ6zh2km5-1ZPiWtwhgo27rM",
  authDomain: "around-everywhere.firebaseapp.com",
  projectId: "around-everywhere",
  appId: "1:863959803675:web:5aecdcccd7cc86cd10d5be",
};
const STAGING = {
  apiKey: "AIzaSyDEXLcV4TjiuQ6V9rJ6qiAyXFe5t6EZmJY",
  authDomain: "around-staging-93c2d.firebaseapp.com",
  projectId: "around-staging-93c2d",
  appId: "1:712574740673:web:2681522b8a7f5098380c40",
};

const host = location.hostname;
const local = host === "localhost" || host === "127.0.0.1";
// A temporary staging preview of this page, for testing real text messages.
const preview = /^around-staging-93c2d--deletion-test-[a-z0-9]+\.web\.app$/.test(host);
const emulator = local && new URLSearchParams(location.search).has("emulator");
const config = emulator
  ? { apiKey: "emulator", projectId: "demo-around-deletion", authDomain: "localhost" }
  : local || preview ? STAGING
  : host === "aroundbee.com" || host === "www.aroundbee.com" ? PROD
  : null;

if (config) start(config);

function start(settings) {
  const app = initializeApp(settings);
  // Nothing is stored in the browser: closing the page signs you out.
  const auth = initializeAuth(app, { persistence: inMemoryPersistence });
  const functions = getFunctions(app, "asia-south1");
  if (emulator) {
    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
    connectFunctionsEmulator(functions, "127.0.0.1", 5001);
    auth.settings.appVerificationDisabledForTesting = true;
  }
  auth.useDeviceLanguage();

  const $ = (id) => document.getElementById(id);
  const steps = ["phone-step", "code-step", "confirm-step", "scheduled-step", "cancelled-step"];
  const show = (step) => {
    steps.forEach((id) => { $(id).hidden = id !== step; });
    $("message").textContent = "";
  };
  const say = (text) => { $("message").textContent = text; };
  let confirmation;

  const call = async (name) => (await httpsCallable(functions, name)()).data;

  const dateText = (ms) => new Intl.DateTimeFormat("en-IN", {
    day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata",
  }).format(new Date(ms));

  /** The 10 digits of an Indian mobile number, however it was typed or pasted. */
  function tenDigits(input) {
    let digits = input.replace(/\D/g, "");
    if (digits.length > 10) digits = digits.replace(/^(0|91)/, "");
    return digits.slice(0, 10);
  }
  $("phone").addEventListener("input", () => { $("phone").value = tenDigits($("phone").value); });

  const AUTH_ERRORS = {
    "auth/invalid-phone-number": "That phone number doesn't look right.",
    "auth/invalid-verification-code": "That code isn't right. Check the text and try again.",
    "auth/code-expired": "That code has expired. Ask for a new one.",
    "auth/too-many-requests": "Too many attempts. Please try again later.",
    "auth/quota-exceeded": "We can't send more codes right now. Please try again later.",
    "auth/captcha-check-failed": "The security check failed. Reload the page and try again.",
    "auth/network-request-failed": "No connection. Check your internet and try again.",
    "auth/invalid-app-credential": "The security check failed. Reload the page and try again.",
    "auth/operation-not-allowed": "We can't send a code to this number.",
  };

  // The server writes these messages for people to read.
  const SHOWABLE = ["functions/not-found", "functions/failed-precondition", "functions/unauthenticated", "functions/resource-exhausted"];

  function explain(error) {
    if (AUTH_ERRORS[error.code]) return AUTH_ERRORS[error.code];
    if (SHOWABLE.includes(error.code)) return error.message;
    console.error(error);
    const code = error.code ? ` (code: ${error.code})` : "";
    return `Something went wrong. Please try again, or email support@aroundbee.com.${code}`;
  }

  async function restart() {
    confirmation = null;
    await signOut(auth).catch(() => {});
    $("code").value = "";
    $("understand").checked = false;
    $("request").disabled = true;
    show("phone-step");
  }

  /** Runs one action with the buttons off; a stale or unusable sign-in starts over. */
  async function busy(button, label, action) {
    const text = button.textContent;
    button.disabled = true;
    button.textContent = label;
    say("");
    try {
      await action();
    } catch (error) {
      const message = explain(error);
      if (["functions/not-found", "functions/unauthenticated"].includes(error.code)
          || /verify your phone number again/i.test(message)) {
        await restart();
      }
      say(message);
    } finally {
      button.textContent = text;
      button.disabled = false;
      $("request").disabled = !$("understand").checked;
    }
  }

  function showScheduled({ deleteAfter, canCancel }) {
    $("delete-date").textContent = dateText(deleteAfter);
    // Cancelling closes as the deletion date begins, so the day before is the last.
    $("cancel-date").textContent = dateText(deleteAfter - 24 * 3600 * 1000);
    $("can-cancel").hidden = !canCancel;
    $("too-late").hidden = canCancel;
    $("cancel").hidden = !canCancel;
    show("scheduled-step");
  }

  $("phone-step").addEventListener("submit", (event) => {
    event.preventDefault();
    const digits = tenDigits($("phone").value);
    // Indian mobile numbers start 6 to 9, the same rule as the app.
    if (!/^[6-9]\d{9}$/.test(digits)) return say("Enter your 10-digit mobile number.");
    const number = `+91${digits}`;
    busy($("send-code"), "Sending…", async () => {
      // A fresh reCAPTCHA each time: a used or failed one can't be reused.
      const holder = document.createElement("div");
      $("recaptcha").replaceChildren(holder);
      const verifier = new RecaptchaVerifier(auth, holder, { size: "invisible" });
      try {
        confirmation = await signInWithPhoneNumber(auth, number, verifier);
      } finally {
        verifier.clear();
      }
      $("sent-to").textContent = number;
      show("code-step");
      $("code").focus();
    });
  });

  $("code-step").addEventListener("submit", (event) => {
    event.preventDefault();
    const code = $("code").value.trim();
    if (!/^\d{6}$/.test(code)) return say("Enter the 6 digits from the text message.");
    busy($("verify"), "Checking…", async () => {
      if (!auth.currentUser) {
        if (!confirmation) return restart();
        await confirmation.confirm(code);
      }
      const status = await call("webDeletionStatus");
      if (status.scheduled) showScheduled(status);
      else show("confirm-step");
    });
  });

  $("understand").addEventListener("change", () => { $("request").disabled = !$("understand").checked; });

  $("request").addEventListener("click", () => busy($("request"), "Scheduling…", async () => {
    showScheduled(await call("requestWebAccountDeletion"));
  }));

  $("cancel").addEventListener("click", () => busy($("cancel"), "Cancelling…", async () => {
    await call("cancelWebAccountDeletion");
    show("cancelled-step");
  }));

  document.querySelectorAll("[data-restart]").forEach((button) => button.addEventListener("click", restart));

  $("web-delete").hidden = false;
}
