# Soutenance — recette et scénarios de démonstration

Document de travail du jour J. Trois parties : ce qui est **conforme au sujet**, ce
qu'il faut **préparer avant**, et les **scénarios chronométrés**.

---

## 1. Recette — conformité au sujet

Vérifié le 11/12/2026 sur `main` et sur la VM.

| Exigence du sujet | État | Preuve |
|---|---|---|
| Dépôt public unique, Rallly importé | ✅ | `app/rallly/` en **v4.15.4**, `LICENSE` AGPL conservée |
| Image custom construite par nous | ✅ | `ghcr.io/…/rallly`, **package public** |
| Stack conteneurisée complète | ✅ | 9 services, un seul point d'entrée |
| Reverse proxy + TLS | ✅ | Caddy, CA interne, 80 → 443 en **308** |
| SSO | ✅ | Authentik, OIDC, groupes et policies |
| **Utilisateur non-root** | ✅ | **7 services sur 9**, les 2 exceptions justifiées |
| **Surface d'attaque réduite** | ✅ | `read_only` et `no-new-privileges` sur les **9**, `cap_drop: [ALL]` partout, **aucun port** hors 80/443 |
| **Scan commenté** | ✅ | 7 images scannées, 4 CVE analysées → `securite.md` §5 |
| Déploiement sur VM | ✅ | VM Énov, et **déploiement automatique** par runner auto-hébergé |
| CI/CD | ✅ | 6 jobs : lint, qualité, image, scan, tests unitaires, déploiement |
| **3 features** | ✅ | voir §2 |
| Documentation | ✅ | 8 documents dans `docs/` + schéma d'architecture |

**Notre code par rapport à l'import figé** : `git diff rallly-import..main -- app/rallly`
→ **43 fichiers, 1582 lignes ajoutées**. C'est la commande à montrer si le jury demande
ce que vous avez écrit vous-mêmes.

### Les trois features sont mergées sur `main`

| Feature | Porteur | Code | Migration |
|---|---|---|---|
| **#8 Réservation** (discussion #139) | P1 | `features/poll/booking/` | `20261116120000_booking_mode` |
| **#4 Expiration** (discussion #134) | P2 | `isPollExpired`, champ `deadline` | — (champ déjà upstream) |
| **Champs personnalisés** (discussion #201) | P3 | `features/poll/custom-fields/` | `20261026120000_custom_participant_fields` |

---

## 2. À préparer AVANT la présentation

### 2.1 Les données de démonstration manquent sur la VM

Au 11/12, la VM ne contient **qu'un seul sondage**, et ses créneaux sont **passés**
(novembre). Les features de P2 et P3 n'ont **aucune donnée préparée** : elles ont été
testées sur les stacks locales.

**Trente minutes avant, créer trois sondages** depuis `https://rallly.10-2-192-3.sslip.io`,
connecté en `alice` :

| Sondage | Réglage à activer | Pour qui |
|---|---|---|
| `Créneaux de soutenance` | **Mode réservation** | P1 |
| `Réunion projet` | **Date limite** à +10 minutes | P2 |
| `Inscription atelier` | **Champs personnalisés** (ex. « Promo », requis) | P3 |

⚠️ Mettre des créneaux **dans le futur**. Rallly ferme automatiquement un sondage dont
toutes les dates sont passées, et un sondage fermé ne démontre plus rien.

### 2.2 Vérifier le réseau de la salle

```bash
curl -s -o /dev/null -w "%{http_code}\n" --max-time 10 https://netbird.enov.icu:4443/
```

**200 attendu.** Si ça expire, la salle filtre le port 4443 et **personne** n'atteindra
la VM, jury compris. Plan B : partage de connexion depuis un téléphone — testé, ça
fonctionne. Voir `vm-enov.md` §10 et le plan B du §5 ci-dessous.

### 2.3 Dernières vérifications

```bash
gh run list --branch main --limit 1          # doit afficher success
ssh root@10.2.192.3 'cd /root/rallly-stack && bash scripts/deploy.sh'
```

---

## 3. Les quatre scénarios, chronométrés

Découpage imposé par le §12 du contrat : **15 minutes**, puis 3 minutes de questions.

### 3.1 — P1, architecture et sécurité (0 → 4 min)

**Montrer** `docs/architecture.md` (le schéma) puis un terminal.

1. **Le point d'entrée unique** — `docker compose ps` : seul Caddy publie des ports,
   et uniquement 80 et 443. *« Aucune base de données n'est joignable. »*
2. **L'isolation** — les trois réseaux applicatifs sont `internal: true` :
   ```bash
   docker compose exec rallly-db ping -c1 1.1.1.1    # échoue : aucun egress
   ```
   *« Une base compromise ne peut rien exfiltrer. »*
3. **Le durcissement** — `read_only` et `cap_drop: [ALL]` sur les 9 services,
   7 sur 9 en utilisateur non privilégié.
4. **Local vs VM** — un seul fichier change, le `.env`. Deux variables : `BASE_DOMAIN`
   et `HTTP_BIND`.
5. **Une limite assumée**, à dire spontanément : *« Docker contourne ufw. Ce qui
   protège réellement, ce n'est pas le pare-feu, c'est l'absence de ports publiés. »*

### 3.2 — P2, SSO et policies (4 → 8 min)

1. `alice` se connecte à Rallly via **Continue with Authentik** → accès accordé, nom
   et e-mail viennent de l'IdP.
2. `bob` (groupe `sans-acces`) → **« Permission refusée »** côté Authentik.
3. `admin` ouvre `mail.10-2-192-3.sslip.io` → accès à Mailpit.
4. **En navigation privée**, ouvrir la même URL → **302 vers Authentik**.
   *C'est la vraie preuve : un anonyme est renvoyé.*
5. Inviter **carol** (`carol@example.org`) → compte créé, groupe `externes`.

### 3.3 — P3, CI/CD (8 → 11 min)

1. Onglet **Actions** : la CI verte sur `main`, ses 6 jobs.
2. Le **package GHCR public**, tags `main` et `sha-<commit>`.
3. **Le déploiement automatique** : ouvrir le job « Déployer sur la VM Énov » et
   montrer le smoke test vert dans son journal.
4. **L'argument fort** — *« L'image déployée porte le tag du commit, pas un tag
   mobile. Soit elle correspond exactement au code, soit le déploiement refuse. »*
5. `git diff rallly-import..main --stat -- app/rallly` → 43 fichiers, 1582 lignes.

### 3.4 — Les trois features (11 → 15 min, 1 min 15 chacune)

**P1 — réservation (#8).** Sondage en mode réservation, 3 créneaux.
`alice` réserve le créneau 1 → accepté. En fenêtre privée, `admin` tente **le même
créneau** → **refusé**, « Ce créneau vient d'être réservé par quelqu'un d'autre ».
Puis tenter **deux créneaux d'un coup** → refusé aussi.
*Phrase à dire :* « La règle est côté serveur, et sous verrou : deux personnes qui
cliquent à la même seconde ne peuvent pas prendre le même créneau. »

**P2 — expiration (#4).** Voter avant l'échéance → accepté. Attendre l'échéance,
recharger → formulaire fermé. **Rejouer la requête depuis l'onglet Réseau** →
**400** côté serveur.

**P3 — champs personnalisés.** Répondre avec un champ requis laissé vide → refusé.
Montrer que l'organisateur voit les réponses, et qu'un autre votant ne les voit pas.

---

## 3bis. Preuves de recette des trois features

Exécutées le **11/12/2026** sur la stack locale, avec **l'image GHCR de l'équipe**
(pas l'image upstream), session réelle d'`alice` via le SSO Authentik. Chaque appel
passe par l'API, donc **sans l'interface** : c'est la démonstration que les règles
tiennent même quand on contourne le formulaire.

| # | Test | Attendu | Obtenu |
|---|---|---|---|
| A | `alice` réserve **un** créneau | accepté | **200** |
| B | Réserver **deux** créneaux d'un coup | refusé | **400** — « you may book at most 1 slot (received 2) » |
| C | Un autre participant prend **le créneau d'alice** | refusé | **409** — « This slot has already been booked by someone else » |
| D | **Deux réservations simultanées** sur un créneau libre | une seule passe | **200 + 409** |
| E | Voter `ifNeedBe` en mode réservation | refusé | **400** — « a slot is either booked or not » |
| F | Voter **après la date limite** (#4) | refusé | **400** — « This poll has expired » |
| G | Champ personnalisé **requis laissé vide** (#201) | refusé | **400** — « Invalid answer to custom field "promo": required » |
| H | Même champ correctement rempli | accepté | **200** |

### Le test D est celui qu'il faut raconter

Deux requêtes **envoyées en parallèle** sur le même créneau libre : l'une réussit,
l'autre reçoit un `409`. Vérification en base juste après :

```
 creneau    | reservations | par
 2026-12-15 |            1 | Alice Martin
 2026-12-16 |            1 | Course 1
 2026-12-17 |            0 |
```

**Une réservation par créneau, jamais deux**, malgré cinq tentatives concurrentes.
C'est exactement le bug décrit dans la discussion #139 — « deux personnes avaient
réservé le même créneau » — et c'est ce que le verrou pessimiste empêche.

### Rejouer ces preuves pendant la démo

Depuis la console du navigateur, connecté, sur la page d'un sondage :

```js
await fetch('/api/trpc/polls.participants.add', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ json: { pollId: '<id>', name: 'Test',
    votes: [{ optionId: '<creneau-deja-pris>', type: 'yes' }] } })
}).then(r => r.status)      // → 409
```

Si le jury demande « et par l'API ? », c'est la réponse en dix secondes.

## 4. Questions probables, et les réponses

| Question | Réponse |
|---|---|
| *« Vos règles sont-elles contournables par l'API ? »* | Non, et on l'a testé : chaque feature a une preuve de refus serveur (`securite.md`, `features.md`). |
| *« Pourquoi Caddy tourne-t-il en root ? »* | Il ne garde qu'une capability, `NET_BIND_SERVICE`. La variante uid 1000 a été **testée et fonctionne**, mais impose un `chown` du volume sur chaque environnement. Documentée en limite assumée. |
| *« Votre scan montre 190 vulnérabilités. »* | Le chiffre brut n'est pas l'indicateur. Exemple : `CVE-2026-31789` ne concerne que les systèmes **32 bits**, nos cibles sont 64 bits. Et `CVE-2023-45853` est marquée `will_not_fix` par Debian : aucune mise à jour n'existe. |
| *« Comment savez-vous que la VM exécute le bon code ? »* | L'image porte le tag du commit. On a eu le cas inverse le 16/11 : smoke test vert et pourtant une migration de retard. D'où ce correctif. |
| *« Qu'est-ce qui n'est pas fait ? »* | Les secrets en variables d'environnement plutôt qu'en `secrets:` Compose, Garage en root, et la CI qui ne tourne pas sur notre runner faute de RAM. Les trois sont écrits dans `securite.md` §4. |

---

## 5. Plan B si le VPN tombe

1. **Partage de connexion** depuis un téléphone — contourne le filtrage de port, testé.
2. **Captures et vidéo de secours**, comme le recommande le §12 du contrat.
3. **La stack locale** : `./stack.sh up` sur un poste, et tout fonctionne à
   l'identique en `*.localhost`. Seules deux variables du `.env` diffèrent — ce qui est
   d'ailleurs **un argument**, pas une excuse.
