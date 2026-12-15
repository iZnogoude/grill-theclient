#!/usr/bin/env node
// grill-theclient — administration des questionnaires, en ligne de commande sur le serveur (jamais par le réseau).
//
//   node outil.mjs publier <fichier.md> --client <nom> [--jours 15] [--charte charte.json] [--tutoiement]
//   node outil.mjs liste
//   node outil.mjs lire <id>                     le Markdown, réponses écrites sous chaque question
//   node outil.mjs prolonger <id> --jours <n>    repousse la date limite de n jours à partir d'aujourd'hui
//   node outil.mjs couper <id>                   désactive le lien tout de suite
//   node outil.mjs purger [--jours 30] [--appliquer]   à blanc sans --appliquer
//
// Variables : DONNEES (./donnees), ORIGINE (adresse publique, pour écrire le lien).

import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Stockage, RE_ID } from './lib/stockage.mjs';
import { ecrireReponses, lire as lireMd, estRepondue } from './lib/format.mjs';

const ICI = dirname(fileURLToPath(import.meta.url));
const stockage = new Stockage(process.env.DONNEES ?? join(ICI, 'donnees'));
const ORIGINE = (process.env.ORIGINE ?? 'http://127.0.0.1:4340').replace(/\/$/, '');
const JOUR = 86_400_000;
const dateFr = (iso) => new Date(iso).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/Paris' });

function options(args) {
  const o = { _: [] };
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      const cle = args[i].slice(2);
      o[cle] = args[i + 1] && !args[i + 1].startsWith('--') ? args[++i] : true;
    } else o._.push(args[i]);
  }
  return o;
}
function arreter(message) { console.error(`Erreur : ${message}`); process.exit(1); }
async function dossierDe(id) {
  if (!RE_ID.test(id ?? '')) arreter('identifiant attendu (16 caractères hexadécimaux).');
  const d = await stockage.dossier(id);
  if (!d) arreter(`aucun questionnaire ${id}.`);
  return d;
}

const commandes = {
  async publier(o) {
    const fichier = o._[0];
    if (!fichier) arreter('fichier Markdown attendu.');
    if (!o.client) arreter('--client <nom> attendu (minuscules, chiffres, tirets).');
    let charte = null;
    if (o.charte) {
      const f = resolve(o.charte);
      charte = { dossier: dirname(f), contenu: JSON.parse(await readFile(f, 'utf8')) };
    }
    const { id, jeton } = await stockage.publier({ fichier: resolve(fichier), client: o.client, jours: Number(o.jours ?? 15), charte, tutoiement: o.tutoiement === true });
    const meta = await stockage.meta(id);
    console.log(`Questionnaire publié : ${meta.titre}`);
    console.log(`Client : ${meta.client}   identifiant : ${id}`);
    console.log(`Valable jusqu'au ${dateFr(meta.expire)}${meta.tutoiement ? '   (textes de la page au tutoiement)' : ''}`);
    console.log('\nLien à envoyer au client (affiché une seule fois, il n\'est enregistré nulle part) :');
    console.log(`${ORIGINE}/q/${id}#${jeton}`);
  },

  async liste() {
    const tout = await stockage.liste();
    if (!tout.length) return console.log('Aucun questionnaire.');
    for (const m of tout) {
      const d = await stockage.dossier(m.id);
      const doc = lireMd(await readFile(join(d, 'questionnaire.md'), 'utf8'));
      const rep = await stockage.reponses(d);
      const faites = doc.questions.filter((q) => estRepondue(rep[q.id])).length;
      const etat = m.etat === 'ouvert' && Date.now() > Date.parse(m.expire) ? 'expiré' : { ouvert: 'ouvert', termine: 'terminé', coupe: 'coupé' }[m.etat];
      const quand = m.etat === 'termine' ? `le ${dateFr(m.termineLe)}` : `jusqu'au ${dateFr(m.expire)}`;
      console.log(`${m.id}  ${m.client.padEnd(16)} ${etat.padEnd(8)} ${faites}/${doc.questions.length} réponses  ${quand}  « ${m.titre} »`);
    }
  },

  async lire(o) {
    const d = await dossierDe(o._[0]);
    const meta = await stockage.meta(o._[0]);
    const md = await readFile(join(d, 'questionnaire.md'), 'utf8');
    const etat = meta.etat === 'termine' ? `terminé le ${dateFr(meta.termineLe)}` : `${meta.etat}, réponses provisoires`;
    console.log(`<!-- Réponses de ${meta.client} au questionnaire ${meta.id} (${etat}). -->\n`);
    console.log(ecrireReponses(md, await stockage.reponses(d)));
  },

  async prolonger(o) {
    const d = await dossierDe(o._[0]);
    const jours = Number(o.jours);
    if (!(Number.isInteger(jours) && jours >= 1 && jours <= 90)) arreter('--jours <1 à 90> attendu.');
    const meta = await stockage.meta(o._[0]);
    if (meta.etat !== 'ouvert') arreter(`questionnaire ${meta.etat === 'termine' ? 'terminé' : 'coupé'} : rien à prolonger.`);
    meta.expire = new Date(Date.now() + jours * JOUR).toISOString();
    await stockage.ecrireMeta(d, meta);
    console.log(`Valable jusqu'au ${dateFr(meta.expire)}.`);
  },

  async couper(o) {
    const d = await dossierDe(o._[0]);
    const meta = await stockage.meta(o._[0]);
    if (meta.etat === 'coupe') return console.log('Déjà coupé.');
    await stockage.ecrireMeta(d, { ...meta, etat: 'coupe', coupeLe: new Date().toISOString() });
    console.log('Lien coupé : le client voit « Questionnaire clos ». Les réponses restent lisibles avec « lire ».');
  },

  async purger(o) {
    const jours = Number(o.jours ?? 30);
    if (o.appliquer !== true) {
      const candidats = (await stockage.liste()).filter((m) => {
        const fin = m.etat === 'termine' ? m.termineLe : m.etat === 'coupe' ? m.coupeLe : m.expire;
        return (m.etat !== 'ouvert' || Date.now() > Date.parse(m.expire)) && Date.now() - Date.parse(fin) > jours * JOUR;
      });
      for (const m of candidats) console.log(`À effacer : ${m.id} ${m.client} « ${m.titre} »`);
      return console.log(`${candidats.length} questionnaire(s) à effacer (à blanc ; ajouter --appliquer).`);
    }
    const effaces = await stockage.purger(jours);
    for (const m of effaces) console.log(`Effacé : ${m.id} ${m.client} « ${m.titre} »`);
    console.log(`${effaces.length} questionnaire(s) effacé(s).`);
  },
};

const [commande, ...reste] = process.argv.slice(2);
if (!commandes[commande]) {
  console.log((await readFile(fileURLToPath(import.meta.url), 'utf8')).split('\n').slice(1, 12).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(commande ? 1 : 0);
}
try { await commandes[commande](options(reste)); } catch (e) { arreter(e.message); }
