import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Stockage } from '../lib/stockage.mjs';
import { DONNEES } from '../playwright.config.js';

const EXEMPLES = fileURLToPath(new URL('../exemples/', import.meta.url));
const stockage = new Stockage(DONNEES);

async function publier(client = 'client-' + Math.random().toString(36).slice(2, 8), tutoiement = false) {
  const charte = { dossier: EXEMPLES, contenu: JSON.parse(await readFile(join(EXEMPLES, 'charte.json'), 'utf8')) };
  const { id, jeton } = await stockage.publier({ fichier: join(EXEMPLES, 'exemple.md'), client, charte, tutoiement });
  return { id, jeton, lien: `/q/${id}#${jeton}`, client };
}

test('sans jeton, le lien est déclaré incomplet', async ({ page }) => {
  const { id } = await publier();
  await page.goto(`/q/${id}`);
  await expect(page.getByRole('heading', { name: 'Lien incomplet' })).toBeVisible();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Lien incomplet' })).toBeVisible();
});

test("le jeton d'un client n'ouvre pas le questionnaire d'un autre", async ({ page }) => {
  const a = await publier(); const b = await publier();
  await page.goto(`/q/${b.id}#${a.jeton}`);
  await expect(page.getByRole('heading', { name: 'Lien invalide' })).toBeVisible();
  await expect(page.getByText('Votre futur site')).toHaveCount(0);
});

test('parcours complet : répondre, revenir, terminer', async ({ page }) => {
  const q = await publier();
  await page.goto(q.lien);
  await expect(page.getByRole('heading', { level: 1, name: 'Votre futur site : quelques précisions' })).toBeVisible();
  await expect(page.getByText('Objet :')).toBeVisible();                       // libellé traduit
  await expect(page.getByRole('heading', { name: 'Contexte' })).toBeVisible();
  await expect(page.locator('.logo')).toBeVisible();                           // charte du client
  await expect(page.getByRole('img', { name: 'La maquette actuelle' })).toBeVisible();
  await expect(page.getByText(/À remplir avant le/)).toBeVisible();

  const q1 = page.locator('#q1');
  await q1.getByLabel('Le dessin en perspective').check();
  await q1.getByLabel('Un commentaire ?').fill('Plutôt le dessin, en couleur.');
  await page.locator('#q2').getByRole('button', { name: 'On en parle de vive voix' }).click();
  await expect(page.locator('#q2').getByRole('button', { name: 'On en parle de vive voix' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Toutes vos réponses sont enregistrées')).toBeVisible();
  await expect(page.getByText('2 questions sur 4 avec une réponse')).toBeVisible();

  // on ferme, on revient : tout est là
  await page.reload();
  await expect(page.locator('#q1').getByLabel('Le dessin en perspective')).toBeChecked();
  await expect(page.locator('#q1').getByLabel('Un commentaire ?')).toHaveValue('Plutôt le dessin, en couleur.');
  await expect(page.locator('#q2').getByRole('button', { name: 'On en parle de vive voix' })).toHaveAttribute('aria-pressed', 'true');

  // fin : la confirmation liste les questions sans réponse
  await page.getByRole('button', { name: "J'ai terminé" }).click();
  const dlg = page.getByRole('dialog', { name: 'Envoyer vos réponses ?' });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByText('2 questions restent sans réponse')).toBeVisible();
  await dlg.getByRole('link', { name: "Vos horaires d'ouverture ?" }).click();
  await expect(dlg).toBeHidden();
  await page.locator('#q3').getByLabel('Votre réponse').fill('Du lundi au vendredi.');
  await page.getByRole('button', { name: "J'ai terminé" }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Envoyer mes réponses' }).click();
  await expect(page.getByText(/Merci ! Vos réponses ont été envoyées/)).toBeVisible();
  await expect(page.locator('#q3 textarea')).toBeDisabled();
  await expect(page.getByRole('button', { name: "J'ai terminé" })).toHaveCount(0);

  // les réponses sont bien sur le serveur, figées
  const meta = await stockage.meta(q.id);
  expect(meta.etat).toBe('termine');
  const rep = await stockage.reponses(await stockage.dossier(q.id));
  expect(rep.q1).toMatchObject({ choix: ['Le dessin en perspective'], texte: 'Plutôt le dessin, en couleur.' });
  expect(rep.q2.statut).toBe('oral');
  expect(rep.q3.texte).toBe('Du lundi au vendredi.');

  await page.reload();
  await expect(page.getByText(/Merci ! Vos réponses ont été envoyées/)).toBeVisible();
  await expect(page.locator('#q1 input[type="checkbox"]').first()).toBeDisabled();
});

test('passée la date limite, le questionnaire est clos', async ({ page }) => {
  const q = await publier();
  const d = await stockage.dossier(q.id);
  await stockage.ecrireMeta(d, { ...(await stockage.meta(q.id)), expire: '2026-01-01T00:00:00.000Z' });
  await page.goto(q.lien);
  await expect(page.getByRole('heading', { name: 'Questionnaire clos' })).toBeVisible();
  await expect(page.getByText('Votre futur site')).toHaveCount(0);
});

test('la page tient dans la largeur, sans défilement horizontal', async ({ page }) => {
  const q = await publier();
  await page.goto(q.lien);
  await expect(page.locator('#q1')).toBeVisible();
  const deborde = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(deborde).toBe(false);
  await expect(page.getByRole('button', { name: "J'ai terminé" })).toBeInViewport();
});

test('aucune erreur dans la console ni requête refusée par la politique de sécurité', async ({ page }) => {
  const erreurs = [];
  page.on('console', (m) => { if (m.type() === 'error') erreurs.push(m.text()); });
  page.on('pageerror', (e) => erreurs.push(e.message));
  const q = await publier();
  await page.goto(q.lien);
  await expect(page.getByRole('img', { name: 'La maquette actuelle' })).toBeVisible();
  expect(erreurs).toEqual([]);
});

test('choix unique : un seul bouton radio retenu', async ({ page }) => {
  const q = await publier();
  await page.goto(q.lien);
  const q2 = page.locator('#q2');
  await expect(q2.getByText('Choisissez une réponse')).toBeVisible();
  await q2.getByLabel('Oui, discrète').check();
  await q2.getByLabel('Non').check();
  await expect(q2.getByLabel('Oui, discrète')).not.toBeChecked();
  await expect(page.getByText('Toutes vos réponses sont enregistrées')).toBeVisible();
  const rep = await stockage.reponses(await stockage.dossier(q.id));
  expect(rep.q2.choix).toEqual(['Non']);
});

test('tutoiement : aucun « vous » dans les textes de la page', async ({ page }) => {
  const q = await publier(undefined, true);
  await page.goto(q.lien);
  await expect(page.getByText('Toutes tes réponses sont enregistrées')).toBeVisible();
  await expect(page.locator('#q1').getByText('Coche ce qui convient (plusieurs réponses possibles)')).toBeVisible();
  await expect(page.locator('#q2').getByText('Choisis une réponse')).toBeVisible();
  await page.getByRole('button', { name: "J'ai terminé" }).click();
  await expect(page.getByRole('heading', { name: 'Envoyer tes réponses ?' })).toBeVisible();
  // les questions de l'exemple sont au « vous » : on ne regarde que les textes de l'outil
  const outil = await page.locator('.echeance, [data-etat], legend, dialog h2, dialog > p, dialog > div > p').allInnerTexts();
  expect(outil.join(' ')).not.toMatch(/\b(vous|vos|votre)\b/i);
});
