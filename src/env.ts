import { defineEnvVars } from '@sveltejs/kit/env';

export const variables = defineEnvVars({
	drugs_spreadsheetId: { static: true },
	narcotics_spreadsheetId: { static: true },
	patients_spreadsheetId: { static: true },
	PUBLIC_ORIGIN: { public: true, static: true },
	PUBLIC_ORIGIN_PROD: { public: true, static: true },
	BETTER_AUTH_SECRET: { static: true },
	GOOGLE_CLIENT_EMAIL: { static: true },
	GOOGLE_PRIVATE_KEY: { static: true },
	DATABASE_URL: { static: true }
});
