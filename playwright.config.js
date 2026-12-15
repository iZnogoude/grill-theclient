import { defineConfig, devices } from '@playwright/test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Par défaut, les tests lancent leur propre serveur. Avec GRILL_URL et GRILL_DONNEES,
// ils visent un serveur déjà lancé (le conteneur, par exemple) et son dossier de données.
const existant = process.env.GRILL_URL;
export const DONNEES = process.env.GRILL_DONNEES ?? join(tmpdir(), 'questionnaire-tests-navigateur');

export default defineConfig({
  testDir: 'tests-navigateur',
  globalSetup: './tests-navigateur/preparation.js',
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: { baseURL: existant ?? 'http://127.0.0.1:4340', locale: 'fr-FR', timezoneId: 'Europe/Paris' },
  projects: [
    { name: 'ordinateur', use: { ...devices['Desktop Chrome'] } },
    { name: 'telephone', use: { ...devices['Pixel 7'] } },
  ],
  webServer: existant ? undefined : {
    command: 'node serveur.mjs',
    url: 'http://127.0.0.1:4340/sante',
    env: { PORT: '4340', DONNEES },
    reuseExistingServer: false,
  },
});
