import { localizePage, t } from "../lib/api.js";

localizePage();
document.title = `${t("extShortName")}: ${t("privacyTitle")}`;
