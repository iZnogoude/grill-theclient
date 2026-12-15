// grill-theclient — serveur des questionnaires : Node seul, sans dépendance.
// Aucune route d'administration : publier, prolonger, couper, lire et purger se font en
// ligne de commande sur le serveur (outil.mjs), jamais par le réseau.
//
// Variables d'environnement :
//   PORT (4340)  HOTE (127.0.0.1)  DONNEES (./donnees)
//   CONFIANCE_PROXY=1    lire l'adresse du visiteur dans X-Real-IP (derrière le proxy)
//   NTFY_URL, NTFY_JETON  notification quand un client termine (facultatif) ; ou
//   NTFY_JETON_FICHIER    fichier contenant le jeton (secret Docker), préféré à NTFY_JETON
//   PURGE_JOURS           efface chaque jour ce qui est clos depuis plus de N jours
//                         (désactivé si absent)

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Stockage, RE_ID } from './lib/stockage.mjs';
import { lire, versClient } from './lib/format.mjs';

const ICI = fileURLToPath(new URL('.', import.meta.url));
const PUBLIC = join(ICI, 'public');
const LIMITES = { texte: 10_000, autre: 2_000, corps: 64 * 1024 };
const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

const ENTETES = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

/** Compteur par adresse sur une fenêtre glissante : `noter` ajoute un événement, `compte` lit. */
function compteur(ms) {
  const vus = new Map();
  const garder = (cle, maintenant) => {
    const t = (vus.get(cle) ?? []).filter((x) => maintenant - x < ms);
    if (t.length) vus.set(cle, t); else vus.delete(cle);
    return t;
  };
  return {
    noter(cle, maintenant) {
      const t = garder(cle, maintenant); t.push(maintenant); vus.set(cle, t);
      if (vus.size > 10_000) for (const k of [...vus.keys()]) garder(k, maintenant);
      return t.length;
    },
    compte: (cle, maintenant) => garder(cle, maintenant).length,
  };
}

export function creerServeur({ donnees, confianceProxy = false, ntfy = null, horloge = () => Date.now() } = {}) {
  const stockage = new Stockage(donnees);
  const requetes = compteur(60_000);        // 120 appels par minute et par adresse
  const echecs = compteur(10 * 60_000);     // 20 jetons faux par 10 minutes, puis blocage
  const verrous = new Map(); // une écriture à la fois par questionnaire

  const enSerie = (id, f) => {
    const suite = (verrous.get(id) ?? Promise.resolve()).then(f, f);
    verrous.set(id, suite.catch(() => {}));
    return suite;
  };

  const envoyer = (res, code, corps, type = 'application/json; charset=utf-8') => {
    res.writeHead(code, { ...ENTETES, 'Content-Type': type });
    res.end(type.startsWith('application/json') ? JSON.stringify(corps) : corps);
  };

  async function lireCorps(req) {
    if (!(req.headers['content-type'] ?? '').startsWith('application/json')) throw Object.assign(new Error(), { code: 415 });
    let taille = 0; const morceaux = [];
    for await (const m of req) {
      taille += m.length;
      if (taille > LIMITES.corps) throw Object.assign(new Error(), { code: 413 });
      morceaux.push(m);
    }
    try { return JSON.parse(Buffer.concat(morceaux).toString('utf8')); } catch { throw Object.assign(new Error(), { code: 400 }); }
  }

  /** Ouvre avec le jeton ; compte les échecs pour bloquer qui essaie des jetons au hasard. */
  async function acces(corps, ip) {
    const o = await stockage.ouvrir(corps?.id, corps?.jeton, horloge());
    if (!o) { echecs.noter(ip, horloge()); return null; }
    return o;
  }

  async function apiOuvrir(corps, ip, res) {
    const o = await acces(corps, ip);
    if (!o) return envoyer(res, 404, { erreur: 'invalide' });
    if (o.etat === 'clos') return envoyer(res, 410, { erreur: 'clos', expire: o.meta.expire });
    const md = await readFile(join(o.dossier, 'questionnaire.md'), 'utf8');
    envoyer(res, 200, {
      questionnaire: versClient(lire(md)),
      reponses: await stockage.reponses(o.dossier),
      etat: o.etat, expire: o.meta.expire, termineLe: o.meta.termineLe ?? null,
      charte: o.meta.charte,
      tutoiement: o.meta.tutoiement === true,
    });
  }

  async function apiRepondre(corps, ip, res) {
    const o = await acces(corps, ip);
    if (!o) return envoyer(res, 404, { erreur: 'invalide' });
    if (o.etat !== 'ouvert') return envoyer(res, 409, { erreur: o.etat });
    const doc = lire(await readFile(join(o.dossier, 'questionnaire.md'), 'utf8'));
    const q = doc.questions.find((x) => x.id === corps.question);
    if (!q) return envoyer(res, 400, { erreur: 'question' });
    const r = corps.reponse ?? {};
    const choix = Array.isArray(r.choix) ? [...new Set(r.choix.filter((c) => q.choix.includes(c)))] : [];
    if (q.unique && choix.length > 1) return envoyer(res, 400, { erreur: 'choix' });
    const propre = {
      texte: typeof r.texte === 'string' ? r.texte.slice(0, LIMITES.texte) : '',
      choix,
      autre: typeof r.autre === 'string' ? r.autre.slice(0, LIMITES.autre) : '',
      statut: ['nsp', 'oral'].includes(r.statut) ? r.statut : null,
      maj: new Date(horloge()).toISOString(),
    };
    await enSerie(o.meta.id, async () => {
      const toutes = await stockage.reponses(o.dossier);
      toutes[q.id] = propre;
      await stockage.ecrireReponses(o.dossier, toutes);
    });
    envoyer(res, 200, { ok: true, maj: propre.maj });
  }

  async function apiTerminer(corps, ip, res) {
    const o = await acces(corps, ip);
    if (!o) return envoyer(res, 404, { erreur: 'invalide' });
    if (o.etat !== 'ouvert') return envoyer(res, 409, { erreur: o.etat });
    const termineLe = new Date(horloge()).toISOString();
    await enSerie(o.meta.id, () => stockage.ecrireMeta(o.dossier, { ...o.meta, etat: 'termine', termineLe }));
    if (ntfy?.url) {
      // Titre et étiquette dans l'adresse : un en-tête HTTP n'accepte pas les accents (« terminé » arrivait abîmé).
      const adresse = new URL(ntfy.url);
      adresse.searchParams.set('title', 'Questionnaire terminé');
      adresse.searchParams.set('tags', 'clipboard');
      fetch(adresse, {
        method: 'POST',
        headers: ntfy.jeton ? { Authorization: `Bearer ${ntfy.jeton}` } : {},
        body: `${o.meta.client} a terminé « ${o.meta.titre} » (${o.meta.id}).`,
      }).then((r) => { if (!r.ok) console.error(`ntfy : refus ${r.status} pour ${o.meta.id}.`); },
        (e) => console.error('ntfy :', e.message));
    }
    envoyer(res, 200, { ok: true, termineLe });
  }

  async function apiFichier(corps, ip, res) {
    const o = await acces(corps, ip);
    if (!o) return envoyer(res, 404, { erreur: 'invalide' });
    if (o.etat === 'clos') return envoyer(res, 410, { erreur: 'clos' });
    const doc = lire(await readFile(join(o.dossier, 'questionnaire.md'), 'utf8'));
    const permis = new Set([...doc.questions.flatMap((q) => q.images.map((i) => i.fichier)), o.meta.charte.logo].filter(Boolean));
    const type = TYPES[extname(corps.nom ?? '').toLowerCase()];
    const chemin = join(o.dossier, 'fichiers', String(corps.nom));
    if (!permis.has(corps.nom) || !type || !existsSync(chemin)) return envoyer(res, 404, { erreur: 'fichier' });
    envoyer(res, 200, await readFile(chemin), type);
  }

  async function statique(res, nom, type) {
    envoyer(res, 200, await readFile(join(PUBLIC, nom)), type);
  }

  const api = { '/api/ouvrir': apiOuvrir, '/api/repondre': apiRepondre, '/api/terminer': apiTerminer, '/api/fichier': apiFichier };

  return createServer(async (req, res) => {
    const ip = (confianceProxy && req.headers['x-real-ip']) || req.socket.remoteAddress || '?';
    const chemin = new URL(req.url, 'http://x').pathname;
    try {
      if (req.method === 'GET' || req.method === 'HEAD') { // Node n'envoie pas de corps pour HEAD
        if (chemin === '/' || /^\/q\/[a-f0-9]{16}$/.test(chemin)) return await statique(res, 'index.html', 'text/html; charset=utf-8');
        if (chemin === '/app.js') return await statique(res, 'app.js', 'text/javascript; charset=utf-8');
        if (chemin === '/style.css') return await statique(res, 'style.css', 'text/css; charset=utf-8');
        if (chemin === '/robots.txt') return envoyer(res, 200, 'User-agent: *\nDisallow: /\n', 'text/plain; charset=utf-8');
        if (chemin === '/sante') return envoyer(res, 200, { ok: true });
        return envoyer(res, 404, 'Introuvable', 'text/plain; charset=utf-8');
      }
      const traiter = api[chemin];
      if (req.method !== 'POST' || !traiter) return envoyer(res, 405, { erreur: 'methode' });
      const maintenant = horloge();
      if (requetes.noter(ip, maintenant) > 120 || echecs.compte(ip, maintenant) >= 20) return envoyer(res, 429, { erreur: 'trop' });
      const corps = await lireCorps(req);
      if (!RE_ID.test(corps?.id ?? '')) { echecs.noter(ip, maintenant); return envoyer(res, 404, { erreur: 'invalide' }); }
      return await traiter(corps, ip, res);
    } catch (e) {
      if (e.code === 413 || e.code === 415 || e.code === 400) return envoyer(res, e.code, { erreur: 'requete' });
      console.error(e);
      if (!res.headersSent) envoyer(res, 500, { erreur: 'serveur' });
    }
  });

}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.env.PORT ?? 4340);
  const hote = process.env.HOTE ?? '127.0.0.1';
  const donnees = process.env.DONNEES ?? join(ICI, 'donnees');
  const jeton = process.env.NTFY_JETON_FICHIER ? readFileSync(process.env.NTFY_JETON_FICHIER, 'utf8').trim() : process.env.NTFY_JETON;
  creerServeur({
    donnees,
    confianceProxy: process.env.CONFIANCE_PROXY === '1',
    ntfy: process.env.NTFY_URL ? { url: process.env.NTFY_URL, jeton } : null,
  }).listen(port, hote, () => console.log(`grill-theclient : http://${hote}:${port}`));

  const jours = Number(process.env.PURGE_JOURS);
  if (Number.isInteger(jours) && jours > 0) {
    const stockage = new Stockage(donnees);
    const purger = () => stockage.purger(jours)
      .then((effaces) => effaces.forEach((m) => console.log(`Purge : ${m.id} (${m.client}) effacé, clos depuis plus de ${jours} jours.`)))
      .catch((e) => console.error('Purge :', e.message));
    purger();
    setInterval(purger, 86_400_000).unref();
  }
}
