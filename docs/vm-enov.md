# Déploiement sur la VM Énov

Procédure réelle suivie pour déployer la stack sur l'infrastructure OpenNebula de la
salle serveur Énov, avec les écarts et les pièges rencontrés. La doc officielle de
référence est [`Enov-Salle-Serveur/Documentation_Public`](https://github.com/Enov-Salle-Serveur/Documentation_Public) ;
ce fichier ne la recopie pas, il note **ce qu'elle ne dit pas**.

## 1. La VM

| Élément | Valeur |
|---|---|
| OpenNebula | VM **#225**, nom `rallie-stack-yohan` |
| Template | **#36** — Ubuntu 24.04 |
| OS | Ubuntu 24.04.4 LTS, noyau 6.8, **x86_64** |
| CPU / RAM | 2 vCPU / 4 Go |
| Disque | 20000 Mo demandés → **18 Go utiles** |
| Réseau | NIC0 = `704_ROBOT_M2` |
| IP (via VPN) | **10.2.192.3** |
| Utilisateur | `root` (clé SSH publique injectée par le contexte OpenNebula) |
| `BASE_DOMAIN` | `10-2-192-3.sslip.io` |

Dimensionnement conforme à la cible du plan (2 vCPU / 4 Go / 20 Go).

## 2. Accès — les quatre pièges du portail

### 2.1 L'URL du portail n'est pas celle qu'on devine
```
http://nebula.cloud.enov.local:2616/fireedge/sunstone
```
⚠️ **`http://` simple et le port `2616` sont obligatoires.** En `https://`, ou sans
le port, `curl` renvoie le code **000** (connexion refusée, pas de certificat) et le
navigateur affiche une page blanche. Alternative par IP, utile quand la résolution
de `nebula.cloud.enov.local` échoue : `http://192.168.101.10:2616`.

### 2.2 Le VPN ne route que deux sous-réseaux
Client **NetBird** sur `netbird.enov.icu`. Une fois connecté, les routes reçues
sont exactement :

| Route | Usage |
|---|---|
| `10.2.192.0/24` | VLAN `ROBOT_M2`, donc la VM |
| `192.168.101.10/32` | le portail Sunstone, et rien d'autre |

Conséquence : le **résolveur DNS interne Énov `192.168.101.253` n'est pas joignable**
(il n'est pas dans les routes poussées). Il est donc inutile de le configurer, ni sur
le poste client ni sur la VM — voir §4.1.

### 2.3 La doc annonce un template, il y en a cinq
La doc publique parle d'« un seul template ». Le portail en propose **5**. Celui
utilisé ici est le **#36 (Ubuntu 24.04)**.

### 2.4 Le quota du datastore n'est pas un multiple de 1024
Le datastore **112** est plafonné à **20000 Mo**, pas 20480. Demander « 20 Go » au
sens informatique (20480 Mo) fait **échouer la création de la VM** sur dépassement de
quota, avec un message peu explicite. Il faut saisir **20000**.

## 3. Préparation du poste client (macOS)

La clé publique déposée sur le portail est `~/.ssh/id_ed25519.pub` (créée au besoin
avec `ssh-keygen -t ed25519`). Le contexte OpenNebula l'injecte dans
`/root/.ssh/authorized_keys` au premier démarrage, d'où :

```bash
ssh root@10.2.192.3
```

Sous Windows, NetBird s'installe comme une application normale et `ssh` est fourni
par Git for Windows (ou par OpenSSH de Windows).

## 4. Préparation de la VM

### 4.1 Piège majeur : le contexte OpenNebula ne fournit aucun DNS
Le `netplan` généré par `one-context` (`/etc/netplan/50-one-context.yaml`) configure
l'adresse et la passerelle mais **ne contient aucun bloc `nameservers`**. Résultat :
`apt update` et `docker pull` échouent sur une résolution de noms, alors que le ping
par IP fonctionne — symptôme trompeur.

Correctif appliqué, **par drop-in `systemd-resolved` et non par netplan** :

```bash
cat > /etc/systemd/resolved.conf.d/99-dns.conf <<'EOF'
[Resolve]
DNS=1.1.1.1 8.8.8.8
FallbackDNS=9.9.9.9
EOF
systemctl restart systemd-resolved
```

**Pourquoi pas netplan** : `one-context` régénère `50-one-context.yaml` à **chaque
démarrage**, toute modification y serait perdue au premier reboot. Le drop-in de
`systemd-resolved`, lui, survit.

Vérification :
```bash
getent hosts download.docker.com
curl -o /dev/null -s -w '%{http_code} %{time_total}s\n' https://download.docker.com
# → 200 0,16s
```

Les résolveurs publics sont utilisés parce que le résolveur interne Énov n'est pas
routé par le VPN (§2.2). Aucun nom interne n'est nécessaire à la stack.

### 4.2 IPv6 : rien à faire
Vérifié : la VM n'a **aucune adresse IPv6 globale ni route IPv6**. Les
enregistrements AAAA renvoyés par le DNS sont donc sans effet, toutes les connexions
sortantes partent en IPv4. Aucun correctif n'a été nécessaire — point vérifié
explicitement parce que c'est une cause classique de `docker pull` lent sur les VM.

### 4.3 Mise à jour des paquets

`git` (2.43.0), `curl` et `ufw` sont **déjà présents** dans le template #36 : rien à
installer, contrairement à ce que prévoyait le plan.

```bash
apt update
DEBIAN_FRONTEND=noninteractive apt -y upgrade
```

190 des 193 paquets proposés ont été mis à jour. Les 3 restants
(`libbluetooth3`, `libopeniscsiusr`, `open-iscsi`) sont retenus par le mécanisme de
**phased updates** d'Ubuntu — un déploiement progressif, pas un échec. Aucun des
trois ne concerne la stack.

⚠️ **Piège rencontré** : la mise à jour d'`openssh-server` arrête `ssh.socket` le
temps de son post-installation. Pendant environ une minute, **toute nouvelle
connexion SSH est refusée** (`Connection refused`) alors que la VM répond au ping.
Les sessions déjà ouvertes, elles, survivent — c'est ce qui a permis à l'`apt
upgrade` d'aller au bout. `ssh.socket` est relancé automatiquement ensuite.

Leçon : lancer les mises à jour longues **détachées de la session SSH**
(`setsid nohup … &`) plutôt que dans le terminal interactif, pour qu'une coupure du
canal n'emporte pas `dpkg` au milieu d'une transaction.

Un redémarrage est requis à l'issue de l'upgrade (`libc6`, `apparmor`, noyau
**6.8.0-146** alors que la VM tourne encore sur 6.8.0-117). Il est volontairement
**reporté à la fin du déploiement**, où il sert de test de résilience : après reboot,
toute la stack doit remonter seule grâce à `restart: unless-stopped`, au swap déclaré
dans `/etc/fstab` et au drop-in DNS de §4.1.

### 4.4 Swap de 2 Go — écart assumé

Le plan ne demande du swap que si la VM est plus petite que la cible ; la nôtre est
pile à la cible (2 vCPU / 4 Go). Il a quand même été ajouté, parce que la marge est
courte : Authentik réclame 2 Go à lui seul, auxquels s'ajoutent deux Postgres,
Rallly, Garage, Caddy et Mailpit sur 3,9 Go utilisables.

```bash
fallocate -l 2G /swapfile
chmod 600 /swapfile          # mkswap refuse un fichier aux permissions trop larges
mkswap /swapfile
swapon /swapfile
printf '/swapfile none swap sw 0 0\n' >> /etc/fstab
printf 'vm.swappiness=10\n' > /etc/sysctl.d/99-swappiness.conf
sysctl --system
```

`vm.swappiness=10` au lieu du défaut 60 : sur une machine qui héberge des bases de
données, on ne veut swapper qu'en cas de **vraie** pression mémoire, pas par
anticipation. Réversible en deux commandes (`swapoff /swapfile && rm /swapfile`,
plus le retrait de la ligne de `fstab`).

Vérifié : `swapon --show` → 2 Go actifs, `swappiness=10`, consommation de 474 Mo au
repos avant déploiement.

### 4.5 Docker

```bash
curl -fsSL https://get.docker.com -o /root/get-docker.sh
sh /root/get-docker.sh
```

Résultat : Docker Engine **29.8.2** et Compose **5.6.0** (le plan exige v2.20+).

**Pas de `usermod -aG docker`**, contrairement au plan : le template Énov ne fournit
que le compte `root`, qui est déjà le propriétaire du socket Docker. Cela nous évite
au passage la limite que le plan demandait de documenter — « appartenir au groupe
`docker` équivaut à être root », puisqu'il n'y a pas de compte non privilégié à qui
accorder cet accès. La contrepartie, à assumer en soutenance : **toute la stack est
pilotée en root sur la VM**, alors qu'un utilisateur dédié serait préférable en
production.

### 4.6 Pare-feu ufw

`ufw` est préinstallé mais **inactif**. L'ordre des trois commandes est **critique** :
activer le pare-feu avant d'avoir autorisé SSH coupe la session en cours et rend la
VM inaccessible (seule la console VNC de Sunstone permettrait alors de la récupérer).

```bash
ufw allow OpenSSH        # 1. D'ABORD, sinon lock-out
ufw allow 80,443/tcp     # 2. Caddy
ufw --force enable       # 3. Seulement maintenant
```

⚠️ **Limite à mentionner en soutenance** : Docker insère ses propres règles dans la
chaîne `DOCKER-USER` d'iptables, **en amont** de celles d'ufw. Les ports publiés par
un conteneur sont donc joignables **même si ufw les refuse**. Ici c'est sans
conséquence — seul Caddy publie des ports, et ce sont précisément 80 et 443 qu'on
veut ouvrir — mais ufw ne doit pas être présenté comme la protection des conteneurs.
Ce qui protège réellement, c'est l'absence de `ports:` sur tous les autres services
et les réseaux `internal: true`.

### 4.7 MTU : le 1450 de la doc Énov ne s'applique pas — mesuré

La doc Énov impose MTU 1450 à cause de l'encapsulation VXLAN. **Testé, et ce n'est
pas nécessaire sur notre chemin réseau.**

Le test doit se faire **depuis l'intérieur d'un conteneur**, pas depuis l'hôte : un
`docker pull` est exécuté par le daemon via `eth0` et ne traverse jamais le bridge
`docker0`. Il ne prouve donc rien sur le réseau des conteneurs — c'est le piège de
cette vérification.

```bash
docker run --rm alpine:3.22 sh -c '
  apk add --no-cache iputils curl
  ping -M do -s 1472 -c 2 1.1.1.1          # 1472 + 28 d en-tetes = trames de 1500
  curl -o /dev/null https://speed.cloudflare.com/__down?bytes=10000000'
```

| Mesure | Résultat |
|---|---|
| `eth0` / `docker0` | MTU 1500 tous les deux (défaut) |
| ping *Don't Fragment*, trames de 1500 octets | **0 % de perte**, RTT 16 ms |
| Téléchargement de 10 Mo en HTTPS depuis le conteneur | **10 000 000 octets en 0,48 s** |

Conclusion : l'encapsulation VXLAN est absorbée par le réseau sous-jacent (jumbo
frames sur l'*underlay*), le système invité peut rester à 1500. **Aucun `mtu:` n'a
été ajouté aux réseaux Compose**, ce qui évite un écart de configuration entre le
local et la VM.

Si un jour le symptôme apparaissait — connexions TCP qui s'établissent puis se
figent au milieu d'un transfert, typique d'une *Path MTU Discovery* cassée — le
correctif serait `ip link set eth0 mtu 1450` plus une clé `driver_opts:
com.docker.network.driver.mtu: 1450` sur chaque réseau de `compose.yml`.

## 5. Déploiement

```bash
git clone https://github.com/MatisRault/Rendu-dev-docker-robin-matis-yohan-projet-groupe-du-fond.git /root/rallly-stack
cd /root/rallly-stack
bash scripts/gen-env.sh
sed -i 's/^BASE_DOMAIN=.*/BASE_DOMAIN=10-2-192-3.sslip.io/' .env
sed -i 's/^HTTP_BIND=.*/HTTP_BIND=0.0.0.0/'               .env
docker compose config -q      # valide avant de démarrer
docker compose pull           # séparé du up : distingue une erreur de pull d'une erreur de démarrage
docker compose up -d
```

Le `.env` est généré **sur la VM**, avec ses propres secrets : rien n'est copié
depuis le poste de développement, et aucun secret ne transite par le dépôt. Il est
créé en permissions `600` par `gen-env.sh`.

Note : séparer `pull` et `up` n'est pas cosmétique. Les images pèsent 2,1 Go au total
(dont 1,4 Go pour Rallly) ; en cas de problème réseau, on sait immédiatement s'il
s'agit du téléchargement ou de la configuration.

### 5.1 État obtenu

| Service | Statut | Ports publiés |
|---|---|---|
| `caddy` | Up (healthy) | **0.0.0.0:80, 0.0.0.0:443** |
| `rallly` | Up (healthy) | aucun (3000 interne) |
| `rallly-db` | Up (healthy) | aucun (5432 interne) |
| `garage` | Up | aucun |
| `mailpit` | Up (healthy) | aucun (8025 et 1025 internes) |
| `ca-export` | Exited (0) | aucun — `network_mode: none` |

Caddy est bien le **seul** service à publier des ports, conformément au contrat §3 de
`00-COMMUN.md`. La CA a été exportée dans le volume `ca_public` (`root.crt`, 627
octets, en lecture seule).

### 5.2 Vérifications depuis le poste client, à travers le VPN

| Test | Résultat |
|---|---|
| `https://rallly.10-2-192-3.sslip.io` | **200** en 0,67 s |
| `https://mail.10-2-192-3.sslip.io` | **200** |
| `https://auth.10-2-192-3.sslip.io` | **502** — attendu, Authentik pas encore livré par P2 |
| `http://` → `https://` | **308** |
| Résolution `rallly.10-2-192-3.sslip.io` | `10.2.192.3` — aucun filtrage anti-rebinding à contourner |
| Émetteur du certificat | `CN=Caddy Local Authority - ECC Intermediate` |
| Page Rallly complète via le VPN | 85 276 octets en 0,40 s |

Ce dernier test confirme le §4.7 **du côté VPN** aussi : un transfert de plusieurs
dizaines de kilo-octets passe sans blocage, donc la *Path MTU Discovery* fonctionne
sur tout le chemin poste → NetBird → VXLAN Énov → conteneur.

### 5.3 Consommation mémoire mesurée

961 Mo utilisés et **0 octet de swap** avec cinq services actifs. Le swap de §4.4
reste donc une assurance non consommée — mais Authentik, qui réclame 2 Go à lui seul,
n'est pas encore déployé. C'est précisément à ce moment-là que la marge sera utile ;
la mesure sera à refaire après la livraison de P2.

### 5.4 Piège majeur : un `git pull` ne met pas à jour une config montée en bind

**Symptôme rencontré, et c'était une faille de sécurité réelle.** Après avoir déployé
Authentik sur la VM, `https://mail.<domaine>` répondait **200** alors que le même
test en local répondait **302**. Autrement dit, **Mailpit était accessible sans
authentification sur la VM**, alors que le `forward_auth` Authentik écrit par P2
était bien présent dans `proxy/Caddyfile` après le `git pull`.

Diagnostic :

```bash
# Sur le disque de la VM : la regle est la
grep -c forward_auth /root/rallly-stack/proxy/Caddyfile        # -> 1
# Dans le conteneur Caddy : elle n'y est pas
docker compose exec caddy grep -c forward_auth /etc/caddy/Caddyfile   # -> 0
```

**Cause.** `compose.yml` monte un **fichier unique**
(`./proxy/Caddyfile:/etc/caddy/Caddyfile:ro`). Un bind mount de fichier suit
l'**inode**, pas le chemin. `git pull` ne modifie pas le fichier en place : il écrit
un nouveau fichier et le renomme par-dessus, ce qui crée un **nouvel inode**. Le
conteneur reste donc attaché à l'ancien inode, désormais détaché de l'arborescence —
il lit indéfiniment l'ancienne configuration.

Deux conséquences contre-intuitives :
- `docker compose up -d` **ne corrige rien** : la définition du service n'a pas
  changé, donc Compose ne recrée pas le conteneur.
- `caddy reload` **ne corrige rien non plus** : il relit le même inode périmé.

**Correctif** — il faut recréer le conteneur :
```bash
docker compose up -d --force-recreate caddy
```
Après quoi `mail.<domaine>` renvoie bien **302** vers
`https://auth.<domaine>/application/o/authorize/…`.

**À retenir pour le script de déploiement de P3** : tout déploiement qui suit un
`git pull` doit recréer les services dont une configuration est montée en bind
(`caddy`, et `garage` pour `config/garage.toml`). Les blueprints Authentik ne sont
pas concernés : ils sont montés en tant que **répertoire**
(`./authentik/blueprints:/blueprints/custom:ro`), et un bind mount de répertoire suit
bien le chemin, donc les nouveaux fichiers y apparaissent normalement.

Généralisation utile : monter un **répertoire** plutôt qu'un fichier unique évite
complètement ce piège.

### 5.5 Piège : `:main` n'est pas « l'image de ce commit »

Rencontré en déployant le 16/11/2026, et **invisible dans le smoke test**.

`scripts/deploy.sh` fait un `git pull` puis tire l'image. Si on tire le tag
`:main`, on obtient le **dernier build vert de `main`**, pas le build du commit
qu'on vient de récupérer. Déployer juste après un merge installe donc l'image
**précédente** : le dépôt est à jour, le conteneur non.

C'est d'autant plus sournois que les **migrations Prisma voyagent dans l'image**.
Le symptôme observé : la colonne `booking_mode` de la feature #139 était absente de
la base alors que `git log` sur la VM montrait bien le commit qui l'ajoute. Et le
smoke test restait **entièrement vert**, puisqu'il ne vérifie que des fonctions qui
existaient déjà.

```bash
# Ce qui a trahi le decalage
docker image inspect ...rallly:main --format '{{.Created}}'   # -> 09:08
gh run list --branch main --limit 1                           # merge a 09:17, CI en cours
```

**Correctif appliqué** : `deploy.sh` déploie désormais
`...rallly:sha-$(git rev-parse --short=7 HEAD)`, le tag que `metadata-action`
produit déjà dans `ci.yml`. Deux issues possibles, toutes deux franches :
l'image existe et correspond **exactement** au code déployé, ou le `pull` échoue
et le script s'arrête **sans toucher à la stack**, en disant que la CI de ce commit
n'a pas fini.

Vérification après correctif :
```bash
docker compose exec rallly-db psql -U rallly -d rallly \
  -c "select migration_name from _prisma_migrations order by finished_at desc limit 1;"
# -> 20261116120000_booking_mode
```

Règle générale à retenir : **un tag mobile ne doit jamais servir à déployer.** Il
sert à suivre, pas à figer.

## 6. Écarts local / VM

| Élément | Local (poste de P1) | VM Énov | Pourquoi |
|---|---|---|---|
| `BASE_DOMAIN` | `localhost` | `10-2-192-3.sslip.io` | Pas de DNS public sur le réseau campus ; `sslip.io` encode l'IP dans le nom |
| `HTTP_BIND` | `127.0.0.1` | `0.0.0.0` | Accès nécessaire depuis le VPN, pas seulement depuis la machine |
| **Architecture CPU** | **arm64** (Apple Silicon) | **x86_64** | Écart non prévu par le plan, qui supposait tout le monde sous Windows/amd64. Toutes les images utilisées sont multi-arch, donc transparent — **mais** l'image GHCR produite par la CI (`ubuntu-latest`, donc amd64) ne tournera pas sur le Mac de P1 sans émulation. À anticiper avec P3 : soit un build multi-arch (`docker/build-push-action` + `platforms: linux/amd64,linux/arm64`), soit P1 teste en local avec `RALLLY_IMAGE=rallly-local:dev` |
| Runtime Docker | Rancher Desktop (moby) | Docker Engine 29.8.2 | Imposé par le poste de P1 ; Compose v2+ des deux côtés, aucune différence de comportement constatée |
| Swap | géré par macOS | **2 Go explicites** | 4 Go de RAM seulement sur la VM |
| `RALLLY_IMAGE` | `lukevella/rallly:4` | `lukevella/rallly:4` pour l'instant → image GHCR dès que P3 l'a publiée | Produite par la CI |
| TLS | CA interne Caddy | CA interne Caddy | **Aucun écart** : identique en local et sur la VM |
| Fichiers Compose | identiques | identiques | Seul le `.env` diffère |
| Pare-feu | aucun | `ufw` actif (22, 80, 443) | Machine exposée sur le VLAN |

## 7. Accès pour le formateur

1. Être connecté au **VPN NetBird Énov** (`netbird.enov.icu`) — sans lui, les trois
   URL sont injoignables.
2. Ouvrir l'une des adresses :
   - Rallly — `https://rallly.10-2-192-3.sslip.io`
   - Authentik — `https://auth.10-2-192-3.sslip.io`
   - Mailpit — `https://mail.10-2-192-3.sslip.io` (réservé aux admins)
3. **Accepter l'avertissement de certificat**, ou importer la CA interne pour le faire
   disparaître : `./stack.sh ca` produit `certs/caddy-root.crt`.
   - macOS : `./stack.sh ca-trust` (ajoute la CA au trousseau).
   - Windows : double-clic → *Installer le certificat* → *Utilisateur actuel* →
     **Autorités de certification racines de confiance**. Firefox a son propre
     magasin (Paramètres → Vie privée et sécurité → Certificats → Importer).
4. Comptes de démo : voir `00-COMMUN.md` §7. **Les mots de passe sont transmis hors
   dépôt** (ils sont générés aléatoirement par `gen-env.sh` sur la VM).

## 8. Reste à faire

- [x] ~~Reboot de validation~~ — **fait le 26/10/2026, tout est remonté seul.**
      Résultats en §9.
- [x] ~~Repasser `RALLLY_IMAGE` sur l'image GHCR~~ — fait le 26/10/2026. L'image
      `ghcr.io/matisrault/…/rallly:main` se télécharge **sans authentification**, donc
      elle est bien publique. Stack redéployée avec elle, `rallly` `healthy`.
- [x] ~~Refaire la mesure mémoire après le déploiement d'Authentik~~ — fait :
      **1871 Mo** utilisés sur 3915 avec les 8 services actifs, et **0 octet de swap
      consommé**. Le dimensionnement 2 vCPU / 4 Go tient confortablement ; le swap de
      §4.4 reste une assurance non consommée.
- [ ] Tester l'accès depuis le poste d'une personne extérieure au groupe
      (*Definition of done* de l'étape 6).

## 9. Test de résilience : reboot complet

Réalisé le 26/10/2026, après 17 jours d'uptime, avec la stack complète (Authentik
compris) et le durcissement de `docs/securite.md` en place. **Aucune intervention
manuelle n'a été nécessaire après le redémarrage.**

| Élément vérifié | Mécanisme censé le maintenir | Résultat |
|---|---|---|
| Noyau | — | **6.8.0-147** (était 6.8.0-117) |
| Swap de 2 Go | ligne dans `/etc/fstab` | **réactivé**, `vm.swappiness=10` conservé |
| Résolution DNS | drop-in `systemd-resolved` | **tenue**, `getent hosts github.com` répond |
| Pare-feu | service `ufw` | **actif** |
| Les 8 services | `restart: unless-stopped` | **tous `healthy`** en ~40 s, `ca-export` `Exited (0)` |
| Les 3 URL en HTTPS | — | `rallly` **200**, `auth` **302**, `mail` **302** |
| Redirection 80 → 443 | — | **308** |
| Mailpit protégé | forward-auth Authentik (P2) | **302** vers l'endpoint d'autorisation |
| Découverte OIDC depuis le conteneur `rallly` | alias réseau + `NODE_EXTRA_CA_CERTS` | **200** |

### Ce que ce test prouve, et qui n'était jusque-là qu'une hypothèse

Le correctif DNS avait été placé dans un **drop-in `systemd-resolved`** plutôt que
dans netplan, au motif que `one-context` régénère netplan à chaque démarrage. Le
reboot le confirme par la mesure :

```bash
grep -c nameservers /etc/netplan/50-one-context.yaml   # -> 0
resolvectl status | grep "DNS Servers"                 # -> 1.1.1.1 8.8.8.8
```

netplan a bien été régénéré **sans aucun serveur DNS**, et la résolution fonctionne
quand même. Un correctif écrit dans netplan aurait été effacé et la VM serait repartie
sans DNS — donc sans pouvoir tirer la moindre image. Le choix n'était pas une
précaution théorique.

Autre enseignement : le noyau installé était **6.8.0-147** et non le 6.8.0-146 relevé
le 9 octobre. `unattended-upgrades` (§2.4 de `docs/securite.md` pour la politique) a
donc bien travaillé pendant les 17 jours d'uptime. Les mises à jour de sécurité
automatiques fonctionnent, mais elles **n'appliquent pas** les correctifs de noyau
sans redémarrage : il reste à planifier.

### Mémoire après reboot
1530 Mo utilisés sur 3915, **0 octet de swap**. À froid, la stack complète consomme
donc environ 1,5 Go ; elle montait à 1871 Mo après plusieurs heures de
fonctionnement. Le dimensionnement 2 vCPU / 4 Go est confortable.

## 10. Runner GitHub Actions auto-hébergé (déploiement)

Le déploiement sur la VM est déclenché par un **runner auto-hébergé** installé sur
cette même VM, et non par une connexion SSH depuis GitHub.

### 10.1 Le risque, et pourquoi il dicte tout le reste

**Notre dépôt est public**, et il doit le rester : l'AGPL de Rallly nous y oblige
puisque nous redistribuons une version modifiée.

Or un runner auto-hébergé sur un dépôt public permet, en principe, à **n'importe
qui** d'exécuter du code sur la machine : il suffit de forker, de modifier un
workflow dans une pull request, et de l'ouvrir. GitHub le déconseille
explicitement. Comme cette VM héberge aussi la stack de démonstration, une
compromission du runner emporterait Authentik, les deux bases et le reverse proxy.

Deux garde-fous, et ils ne sont pas optionnels :

**1. Le job est limité aux push sur `main`.**
```yaml
if: github.event_name == 'push' && github.ref == 'refs/heads/main'
```
Il ne s'exécute **jamais** sur un événement `pull_request`, donc jamais sur du code
venu d'un fork. Seul du code déjà relu et mergé est déployé. **Élargir ce `if:` ou
ajouter `pull_request` rouvrirait le trou en grand.**

**2. Le compte runner n'a aucun privilège.**

### 10.2 Écart assumé avec le montage de référence

Le montage pris pour modèle place le compte runner dans le groupe `docker` **et**
dans `sudo` avec `NOPASSWD:ALL`. Nous n'avons copié **ni l'un ni l'autre**.

La raison tient en une phrase : **appartenir au groupe `docker` équivaut à être
root** (§3.1 de [`securite.md`](securite.md)). Un `docker run -v /:/host` depuis un
workflow donne la machine entière, et aucune restriction `sudoers` n'y change quoi
que ce soit. Mettre le compte dans `docker` *puis* restreindre `sudo` revient à
verrouiller la porte en laissant la fenêtre ouverte.

Notre compte `runner` (uid 1000) n'est donc dans **aucun** groupe privilégié. Il ne
peut lancer qu'un seul programme en root, nommé explicitement :

```
# /etc/sudoers.d/runner-deploy   (0440)
runner ALL=(root) NOPASSWD: /opt/rallly/deploy-vm.sh
```

Vérifié après installation :

| Tentative depuis le compte `runner` | Résultat |
|---|---|
| `sudo -n /bin/id` | `sudo: a password is required` |
| `docker ps` | `permission denied` sur le socket |
| `cat /root/rallly-stack/.env` | `Permission denied` |
| `sudo -n /opt/rallly/deploy-vm.sh` | **autorisé**, et rien d'autre |

### 10.3 La surface de déploiement

Le workflow ne lance jamais `docker` directement. Il appelle ce seul script, qui
appartient à root :

```sh
#!/bin/sh
set -eu
STACK=/root/rallly-stack
cd "$STACK"
if [ "${1:-}" = "compose" ]; then shift; exec docker compose "$@"; fi
exec "$STACK/scripts/deploy.sh" "$@"
```

Le mode `compose` sert aux étapes d'observation du workflow (`ps`, `logs`). Le mode
par défaut délègue à `scripts/deploy.sh`, qui fait le `git pull`, tire l'image
**épinglée au commit** (§5.5), recrée les services dont la configuration montée a
changé (§5.4) et lance le smoke test.

### 10.4 Installation

```bash
useradd -m -s /bin/bash runner          # aucun groupe privilegie
su - runner -c 'mkdir -p ~/actions-runner && cd ~/actions-runner &&
  curl -sSLo r.tar.gz https://github.com/actions/runner/releases/download/v2.338.0/actions-runner-linux-x64-2.338.0.tar.gz &&
  tar xzf r.tar.gz && rm r.tar.gz'
/home/runner/actions-runner/bin/installdependencies.sh
# puis, avec un token genere par un ADMIN du depot :
su - runner -c '~/actions-runner/config.sh --url <URL_DEPOT> --token <TOKEN> \
  --name rallly-vm --labels self-hosted,linux,rallly-vm --unattended'
cd /home/runner/actions-runner && ./svc.sh install runner && ./svc.sh start
```

⚠️ **Le token exige la permission `admin` sur le dépôt.** Un collaborateur en
`write` reçoit un **403** sur `POST /repos/{owner}/{repo}/actions/runners/registration-token`.
Seul le propriétaire du dépôt peut le générer, et il expire au bout d'une heure.

### 10.5 Pourquoi la CI reste sur `ubuntu-latest`

L'intention initiale était d'exécuter aussi `type-check`, le lint et les tests sur
le runner. Deux obstacles l'interdisent sur **cette** VM :

| Besoin | Disponible ici |
|---|---|
| `next build` : **> 5 Go de RAM** (mesuré, cf. [`ci-cd.md`](ci-cd.md)) | **3,9 Go** |
| Cache pnpm + turbo d'un monorepo : plusieurs Go | **7,4 Go** libres sur 18 |

À reconsidérer avec une VM dédiée, qui aurait aussi le mérite de ne pas héberger la
stack de démonstration.
