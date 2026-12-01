// Project settings. Pass the result of configure() to Storeys or Handler.
// Unknown keys are kept, so a project can hang its own values here (LOGIN_URL,
// fetchUser, data, …). Views read them; storeys does not invent a second config file.

export function configure(settings = {}) {
  return {
    ...DEFAULTS,
    ...settings,
    INSTALLED_APPS: settings.INSTALLED_APPS ?? DEFAULTS.INSTALLED_APPS,
    MIDDLEWARE: settings.MIDDLEWARE ?? DEFAULTS.MIDDLEWARE,
  };
}

export const DEFAULTS = {
  INSTALLED_APPS: [],
  ROOT_URLCONF: [],
  ROOT_HASHCONF: [],
  MIDDLEWARE: [],
  APPEND_SLASH: true,
  LOGIN_URL: '/accounts/login/',
  REDIRECT_FIELD_NAME: 'next',
  STATIC_URL: '/static/',
  CSRF_HEADER: 'X-CSRFToken',
  CSRF_COOKIE: 'csrftoken',
};
