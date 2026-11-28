// Keep a native dynamic import when loading the shared browser module from CommonJS.
module.exports = () => import("./sql-lab-compare.mjs");
