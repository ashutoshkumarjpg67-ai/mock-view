// App configuration — branding lives here so the final name is a one-line change
// (also update name/short_name in manifest.webmanifest to match).
// Cloud mode turns on automatically when both Supabase values below are filled
// (see supabase/schema.sql and README.md). The anon key is a public key; data
// safety comes from Row Level Security, not from hiding this key.
// Until then the app runs in Local Mode: login + data stay on this device.
window.APP_CONFIG = {
  APP_NAME: "Mock View",
  TAGLINE: "by Target Academy • Har Sarkari Exam, Ek Platform",
  ADMIN_EMAIL: "ashutoshkumarjpg67@gmail.com",
  SUPABASE_URL: "",
  SUPABASE_ANON_KEY: "",
  ALLOW_SIGNUP: true,
  VERSION: "4.0.0"
};
