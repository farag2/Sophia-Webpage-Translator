import { api } from "./api.js";

// Firefox asks for consent to send page text at install time (data_collection_permissions).
// Chrome has no such prompt, so the extension asks on its own page before the first translation.
const BUILT_IN = !!api.runtime.getManifest().browser_specific_settings?.gecko?.data_collection_permissions;

export const hasConsent = async () =>
  BUILT_IN || (await api.storage.local.get({ consent: false })).consent;

export const giveConsent = () => api.storage.local.set({ consent: true });

export const openConsentPage = () =>
  api.tabs.create({ url: api.runtime.getURL("welcome/welcome.html") });
