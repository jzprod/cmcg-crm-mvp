# CMCG Agent : installation et utilisation

**CMCG Agent** est une petite application installée sur le PC portable de chaque agente. Elle :

- capte automatiquement les nouveaux messages WhatsApp (numéro, premier message, code pub) et crée le prospect dans le Sales Desk de l'agente ;
- vérifie les doublons : un numéro déjà connu n'est jamais créé deux fois ;
- lit en un clic (📷) la liste des discussions WhatsApp pour rattraper les messages manqués (PC éteint, discussion ouverte, etc.) ;
- permet d'appeler depuis le PC (appel WhatsApp ou appel normal) ;
- prépare en un clic le bon message WhatsApp (confirmation de RDV avec le jour et l'heure exacts, localisation, relance…) et les fichiers du centre qui vont avec (plan, vidéo d'accès, brochure) : WhatsApp s'ouvre avec le message déjà écrit, **l'agente appuie elle-même sur Entrée** ;
- **envoie toute seule la confirmation d'un RDV** au moment où l'agente le fixe : le texte (jour, heure, adresse, itinéraire), puis le plan, la vidéo d'accès et le message vocal du centre ;
- montre dans **Écoute WhatsApp** chaque message entendu, même ceux des contacts enregistrés, pour vérifier que rien n'est perdu ;
- se protège par un **nom d'utilisateur et un mot de passe** pour chaque agente ; l'administrateur ouvre tous les comptes du PC avec le compte **admin** ;
- envoie au CRM, toutes les 10 minutes, une **copie de chaque prospect** (statut, notes, rappels, RDV, historique) et, toutes les 5 minutes, les **chiffres** du jour par code pub.

> **Confidentialité.** Les prospects se travaillent **sur le PC de l'agente**. Le CRM en garde une copie que l'administrateur consulte **sans pouvoir la modifier**. Ne partent jamais au CRM : les mots de passe, les captures d'écran, les fichiers du centre et le texte des messages envoyés par l'application. Dans l'application, la pastille « CRM synchronisé » montre ce qui part.

---

## 1. Avant de commencer (administrateur)

| Il faut | Où / comment |
|---|---|
| Un PC Windows 10 ou 11 | La session Windows de l'agente (pas besoin des droits administrateur) |
| L'application **WhatsApp pour Windows** | Microsoft Store ou whatsapp.com/download, connectée au **numéro WhatsApp de travail de l'agente** (compte WhatsApp ou WhatsApp Business). |
| Internet | Pour envoyer au CRM la copie des prospects et les chiffres, et pour créer un accès (l'application fonctionne aussi hors ligne et renvoie plus tard) |
| Node.js 22.13 ou plus récent | Proposé automatiquement par l'installation (winget), sinon https://nodejs.org (version LTS) |
| Le fichier `cmcg-agent.zip` | Fabriqué depuis le dépôt : `powershell -ExecutionPolicy Bypass -File agent-app\pack.ps1` (il est créé dans `dist\`) |
| La clé de l'agente | CRM → **Agent reports** → **Laptop app keys** → **Create key** à côté de son nom. La clé (`cmcg_…`) ne s'affiche **qu'une fois** : copiez-la tout de suite. |
| L'adresse du centre, le lien Google Maps, le lien de la vidéo d'accès | CRM → **Sales Desk** → **Réglages** → **Messages WhatsApp et centre**. Les textes des messages se modifient au même endroit. |
| Les fichiers du centre (plan, vidéo d'accès, brochure) | Dans le dossier **Documents\CMCG Médias** du PC (créé à l'installation) ou un dossier partagé : section 4. |

Une clé par PC, celle de l'agente qui l'utilise. Une autre agente sur le même PC crée simplement son accès (section 2) : pas besoin d'une autre clé. Si un PC est perdu ou change de main : **Revoke** dans le CRM. Si la clé est perdue : **Replace key** (l'ancienne cesse de fonctionner).

## 2. Installer (10 minutes, une seule fois)

1. Copiez `cmcg-agent.zip` sur le PC, clic droit → **Extraire tout**.
2. Dans le dossier extrait : clic droit sur `install.ps1` → **Exécuter avec PowerShell**.
   - Si Windows bloque le script : clic droit sur `install.ps1` → Propriétés → cochez **Débloquer** → OK, puis recommencez.
   - Ou bien ouvrez PowerShell dans ce dossier et tapez : `powershell -ExecutionPolicy Bypass -File install.ps1`
3. Si Node.js manque, répondez **O** pour l'installer, puis laissez finir.
4. L'installation :
   - copie l'application dans `%LOCALAPPDATA%\CMCG-Agent\app` ;
   - la démarre **automatiquement avec Windows**, en arrière-plan : les messages sont captés même si la fenêtre est fermée ;
   - crée l'icône **CMCG Agent** sur le bureau ;
   - ouvre la fenêtre de l'application.
5. Dans la fenêtre « Connecter ce PC au CRM » :
   - **Adresse du CRM** : l'adresse que vous ouvrez dans le navigateur pour le CRM (elle commence par `https://`) ;
   - **Clé de l'application** : la clé `cmcg_…` de l'agente ;
   - **Mot de passe admin de ce PC** (deux fois) : avec le nom d'utilisateur **admin**, il ouvre tous les comptes de ce PC. Gardez-le pour vous ;
   - **Connecter**. Le premier rapport part tout de suite : il apparaît dans le CRM (Agent reports) en moins d'une minute, suivi de la copie des prospects.
6. Chaque agente crée ensuite **son accès** (ci-dessous).

**Zip personnel de l'agente** (`cmcg-agent-souad.zip`, `cmcg-agent-wiam.zip`…) : il contient déjà sa clé et le mot de passe admin (fichier `cmcg-agent-cle.txt`). L'étape 5 se fait toute seule : après l'installation, l'application se connecte au CRM, efface ce fichier et affiche directement l'écran de connexion. Sans internet, elle réessaie chaque minute. Ne donnez ce zip qu'à cette agente : la clé est dedans. L'administrateur le prépare avec `agent-app\pack.ps1 -Agent souad -KeyFile dist\keys\souad.txt` (lignes `CRM=…`, `CLE=…`, et `ADMIN=…` facultatif).

Une réinstallation ou une mise à jour (relancer `install.ps1` avec un nouveau zip) **ne touche jamais** aux données de l'agente. Une fenêtre CMCG Agent restée ouverte charge la nouvelle version toute seule dans les secondes qui suivent (jamais pendant que l'agente tape).

### Comptes et mots de passe

- **Créer mon accès** (écran de connexion) : prénom et nom, **nom d'utilisateur** (3 à 30 lettres ou chiffres, sans espace ni accent, par exemple `souad.b`) et mot de passe (6 caractères minimum). Il faut Internet : le CRM relie ce nom d'utilisateur à l'agente.
  - L'agente de la clé du PC coche **« Je suis … »** : elle garde les prospects déjà sur ce PC.
  - Une agente qui existe déjà dans le CRM sous le même prénom y est reliée ; sinon le CRM crée une nouvelle agente. Une nouvelle agente **ne reçoit pas** de prospects Meta automatiques tant que l'administrateur ne l'a pas activée dans la répartition des leads.
- Chaque agente ne voit **que ses prospects**. Les nouveaux messages WhatsApp captés vont à la dernière agente connectée sur ce PC.
- **admin** + le mot de passe admin ouvre tous les comptes. **👥 Comptes** : ouvrir le compte d'une agente, lui donner un nouveau mot de passe si elle l'a oublié, changer le mot de passe admin.
- **Se déconnecter** est en haut à droite. Après un redémarrage du PC ou de l'application, ou 12 h sans activité, on se reconnecte.
- 5 mauvais mots de passe de suite : il faut attendre une minute.

## 3. Régler WhatsApp et Windows (indispensable pour la capture automatique)

L'application lit les **notifications Windows** de WhatsApp. Si WhatsApp n'affiche pas de notification, le message n'est pas capté automatiquement.

### Régler les notifications

CMCG Agent travaille avec l'application **WhatsApp pour Windows** (pas WhatsApp Web : il ouvre un nouvel onglet à chaque clic). C'est un **appareil lié** au téléphone : ouvrez WhatsApp sur le téléphone au moins une fois tous les 14 jours, sinon il se déconnecte ; un appareil lié inactif 30 jours est déconnecté.

**Dans WhatsApp** → Paramètres → Notifications :
- **Notifications de messages** : activées ;
- **Afficher les aperçus** : activé (sans aperçu, la notification ne contient ni le numéro ni le message) ;
- ne mettez pas en **sourdine** et n'**archivez** pas les discussions de prospects.

**Dans Windows** → Paramètres → Système → Notifications :
- **Notifications** : activées ;
- **WhatsApp** : activé, avec « Afficher les notifications dans le centre de notifications » ;
- évitez le mode **Ne pas déranger** pendant les heures de travail.

**Alimentation** → Paramètres → Système → Alimentation : sur secteur, ne pas mettre en veille pendant la journée. WhatsApp reste **ouvert** toute la journée (la fenêtre peut être réduite).

**Test (à faire à chaque installation).** Cliquez sur la pastille **WhatsApp : à l'écoute** : la fenêtre **Écoute WhatsApp** s'ouvre. Réduisez la fenêtre WhatsApp, puis, depuis un autre téléphone, envoyez « Bonjour A7 » au numéro de l'agente.
- En quelques secondes, le message apparaît dans la liste. Un numéro inconnu devient un prospect (« Nouveau prospect ajouté ») ; un **contact enregistré** (WhatsApp montre son nom, pas son numéro) apparaît en orange : tapez son numéro et **Ajouter** si c'est un prospect, sinon ignorez-le.
- La ligne « Depuis le démarrage : n notification(s) WhatsApp » aide à trouver la panne : **0** = WhatsApp n'envoie pas de notification à Windows (revoir ci-dessus).
- Supprimez ensuite le prospect de test (statut « Faux numéro »).

> **Ce que l'écoute ne peut pas voir.** WhatsApp n'envoie pas de notification quand le PC est éteint ou en veille, quand WhatsApp est fermé, et souvent pas quand sa fenêtre est au premier plan (surtout pour la discussion ouverte). C'est pour cela que l'agente fait une **capture** trois fois par jour (section 6). Avec les deux, aucun prospect n'est perdu.

> **Numéro de travail seulement.** L'écoute entend tous les messages du numéro connecté (un groupe ne crée jamais de prospect, mais peut apparaître dans la liste Écoute WhatsApp). La liste Écoute WhatsApp reste sur le PC ; le premier message d'un nouveau prospect est gardé dans sa fiche, copiée au CRM. Connectez de préférence le numéro WhatsApp de travail.

## 4. Appeler et écrire depuis le PC

### Appeler

Trois boutons sur chaque prospect : 📞 **Appeler** (carte SIM), 📞 **WA** / **Appel WhatsApp**, et 💬 **WhatsApp** (discussion).

- **Pendant l'appel** (application CMCG Agent, téléphone branché en USB) : la fenêtre du résultat s'ouvre dès que le téléphone compose. En haut, une barre : **Raccrocher** (appel normal ou appel WhatsApp), **Vocal** (le téléphone enregistre un message vocal WhatsApp : vous parlez, **Pause** / **Reprendre**, puis **Envoyer**, ou la corbeille pour l'effacer), **Localisation** (le téléphone envoie sa position actuelle dans WhatsApp) et un bouton pour chacun de vos messages rapides. Rien n'est noté comme envoyé tant que WhatsApp ne l'a pas pris. Si le téléphone pose une question (autorisation, GPS), répondez-y sur le téléphone puis recliquez. **Un seul appel à la fois** : tant qu'un appel est en cours, l'application refuse d'en lancer un autre, raccrochez d'abord. La **Localisation** et vos messages peuvent partir pendant l'appel ; le **Vocal** s'enregistre après avoir raccroché (WhatsApp n'enregistre pas pendant un appel), et pendant qu'un vocal est en cours la Localisation attend que vous l'ayez envoyé ou effacé. Comptez environ 5 secondes pour raccrocher un appel WhatsApp, 10 secondes pour démarrer un vocal, 15 secondes pour la localisation.
- **Vos messages rapides** (« Tous les messages » → **＋ Nouveau message**) : donnez un nom au bouton, écrivez le texte, puis cliquez (ou glissez) les éléments à ajouter : prénom, nom, formation, date et heure du RDV, adresse, lien Maps, vidéo… Chaque élément est remplacé pour le prospect ; s'il manque (pas de RDV, pas d'adresse), sa ligne est laissée de côté. **Localisation actuelle** ajoute la position du téléphone, et les cases « Médias du dossier » joignent des fichiers du dossier « CMCG Médias ». L'aperçu montre ce que le prospect recevra.

- **Appel WhatsApp en un clic** : bouton **Appel WhatsApp** (📞 avec « WA »). WhatsApp n'a pas de lien qui lance un appel ; l'application fait donc ce que vous feriez :
  1. elle ouvre la discussion du prospect dans l'application WhatsApp et la met au premier plan (même si WhatsApp était réduit ou derrière une autre fenêtre) ;
  2. elle lit l'en-tête de la discussion (reconnaissance de texte de Windows) et vérifie que c'est bien **ce** prospect :
     - son **numéro** s'affiche (contact non enregistré : le cas de presque tous les prospects) ;
     - ou c'est un **contact enregistré** dans WhatsApp, même sous un autre nom que dans le CRM : l'application voit que WhatsApp est passé à une **autre discussion** que celle affichée avant le clic (un numéro qui n'est pas sur WhatsApp laisse l'ancienne discussion : pas d'appel). Elle retient alors le nom WhatsApp de ce prospect, sur ce PC seulement, et le reconnaît directement les fois suivantes ;
  3. elle cherche l'icône d'appel **par sa forme**, sur la ligne de cet en-tête (vidéo, appel, recherche, menu), où qu'elle soit à l'écran : aucune position fixe, la taille de l'écran, le zoom et la place de la fenêtre n'ont pas d'importance ;
  4. elle attend que la fenêtre ne bouge plus, vérifie qu'aucune autre fenêtre ne couvre l'icône, puis clique **une fois**. Le pointeur de la souris bouge un instant, puis revient où il était.

  Au moindre doute (contact non vérifié, icônes différentes, fenêtre couverte), **elle ne clique pas** : la discussion reste ouverte et un message dit de cliquer vous-même sur l'icône d'appel. Un seul cas courant : un contact enregistré sous un autre nom, **déjà affiché** dans WhatsApp avant le clic, et jamais appelé depuis l'application (rien ne prouve alors que c'est lui). Cliquez l'icône vous-même cette fois ; dès qu'elle l'aura reconnu une fois, ce ne sera plus nécessaire. Comptez 3 à 5 secondes. Ne touchez pas la souris pendant ce temps. La fenêtre du résultat s'ouvre ensuite dans CMCG Agent : notez-le (le clic ne prouve pas que la personne a répondu).
- **Appel normal (carte SIM)** : avec **Lien avec le téléphone** (Phone Link) de Windows.
  1. Sur le PC, ouvrez « Lien avec le téléphone » et associez le téléphone de l'agente (Android : application « Lien avec Windows » ; iPhone : pris en charge par Bluetooth).
  2. Activez les appels dans Lien avec le téléphone (Bluetooth activé sur les deux appareils).
  3. Windows → Paramètres → Applications → Applications par défaut → cherchez **TEL** → choisissez **Lien avec le téléphone**.
  4. Le bouton 📞 de la fiche lance alors l'appel avec le téléphone de l'agente, depuis le PC.

Cliquer sur un bouton d'appel **ne prouve pas** que l'appel a eu lieu : notez toujours le résultat de l'appel dans la fiche. Seuls les résultats notés comptent dans les chiffres envoyés au CRM.

### Messages prêts (WhatsApp)

Dans la fenêtre d'un prospect (bouton rose **Options** au bout de sa ligne), partie **Envoyer sur WhatsApp** :

- **Le bouton vert** est le message qui convient maintenant à ce prospect : premier message, appel sans réponse, confirmation du RDV, rappel du RDV (la veille ou le jour même), RDV manqué, relance. Il change tout seul selon la situation et n'est plus proposé une fois ouvert. Le même bouton apparaît sur les cartes d'**Aujourd'hui** et sur **PROSPECT SUIVANT**.
- Un clic ouvre la discussion dans WhatsApp avec le texte **déjà écrit** : prénom, jour et heure exacts du RDV (« demain, samedi 12 décembre à 15h00 »), adresse, liens. Relisez, modifiez si besoin, puis appuyez sur **Entrée**. Un seul message part tout seul : la confirmation d'un RDV (voir plus bas).
- **Si le message a des fichiers joints** (ligne « + 2 fichier(s) joint(s) » sous le texte) : au même clic, les fichiers sont copiés. Dans WhatsApp : **Entrée** (le texte part), puis **Ctrl + V** (les fichiers apparaissent) et **Entrée**.
- **Autres messages** : tous les messages. **📍 Localisation** : adresse, lien Google Maps et lien de la vidéo d'accès en un seul message. Les boutons 🖼️ 🎬 📎 envoient un seul fichier du centre (Ctrl + V puis Entrée). **Copier le numéro** : pour le coller ailleurs.
- La première fois, la fenêtre CMCG Agent demande **« Ouvrir WhatsApp ? »** : cochez **Toujours autoriser** puis cliquez sur **Ouvrir**.
- L'historique du prospect note « Message … ouvert dans WhatsApp » : cela ne prouve pas que le message a été envoyé.
- Les textes, l'adresse et les liens viennent du CRM (réglés par l'administrateur). Le PC les reçoit dans l'heure, ou tout de suite avec **CRM synchronisé** → **Synchroniser maintenant**.

### Listes des formations et des niveaux (crayons à côté des titres de colonne)
Niveau, Formation et Ville se choisissent dans une liste : un clic pour choisir, un clic pour changer (plus de texte libre). Le crayon ✎ à côté de « Formation » (ou ⚙ → *Edit course list*) ouvre la liste des formations de ce PC : ajouter, retirer, renommer, changer l'ordre, puis *Save*. Pas besoin de nouvelle installation. Liste de base : RH, RH Executive, Compta, Compta complète, Cours de soutien. Le crayon à côté de « Niveau / Étude » (ou ⚙ → *Edit level list*) fait la même chose pour les niveaux : la liste du CRM tant que le PC n'a pas la sienne ; « Sans niveau » reste toujours (ce choix classe le prospect non qualifié). Les prospects déjà saisis gardent leur formation et leur niveau. La fenêtre ⚙ des réglages est en anglais.

### Mes statuts (fenêtre des statuts → « Mes statuts »)
Chacun peut créer ses propres statuts (ex. « Vient avec une amie ») : fenêtre des statuts → *Nouveau statut* / *Modifier*, ou ⚙ → *Edit my statuses*. Un nom et une relance (aucune, 1 jour… 1 mois). Un clic sur ce statut met l'étiquette sur le prospect, qui reste « En discussion » dans la liste, et crée la relance. Les vrais statuts du CRM (RDV, BV, Inscrit…) et les envois à Meta ne changent pas. Tout autre résultat (RDV, sans réponse…) enlève l'étiquette.

### Mes messages rapides (bouton ✈ sur la ligne)

Chaque agente crée **ses propres messages** : ceux qu'elle envoie souvent (localisation, horaires, prix, documents à apporter…).

- Bouton bleu **✈** au bout de la ligne d'un prospect (ou **Messages** sur les cartes d'Aujourd'hui) : la liste de **ses messages** puis des **messages du centre**, avec le texte tel qu'il partira (prénom, RDV, adresse déjà remplis).
- **＋ Nouveau message** : un nom, un texte (mêmes mots remplacés que les messages du centre : `{prenom}`, `{adresse}`, `{maps}`, `{video}`…) et jusqu'à 5 fichiers du dossier CMCG Médias à joindre. **Modifier** / **Supprimer** à côté de chaque message.
- **Envoyer** : l'application ouvre la discussion du prospect, vérifie que c'est bien lui, colle le texte et les fichiers puis envoie, comme la confirmation du RDV. Ne touchez ni la souris ni le clavier pendant ce temps. Rien ne part sans ce clic.
- L'historique du prospect note le nom du message envoyé. Les messages sont gardés sur le PC, par agente.

### Confirmation du RDV : envoyée toute seule

Quand l'agente fixe ou reporte un RDV, la fenêtre du RDV a une case verte **Envoyer tout de suite sur WhatsApp**, cochée d'avance (son choix est retenu sur ce PC). Elle montre ce qui va partir. Dès le clic sur **Fixer le RDV** :

1. l'application ouvre la discussion du prospect dans WhatsApp et vérifie à l'écran que c'est bien lui, comme pour l'appel en un clic ;
2. elle colle le texte du message « RDV fixé » (jour et heure exacts, adresse, lien Google Maps, lien de la vidéo) et appuie sur Entrée ;
3. elle colle les fichiers du dossier des médias dont le nom commence par `localisation` (photo du plan, vidéo d'accès, message vocal), attend l'aperçu de WhatsApp, puis appuie sur Entrée.

Une petite fête (confettis, date du RDV, nombre de RDV du jour) s'affiche d'abord pendant deux secondes, puis l'envoi commence. Comptez ensuite 10 à 20 secondes. **Ne touchez ni la souris ni le clavier pendant ce temps** : les touches vont à la fenêtre qui est devant. Un message vert confirme ensuite : « Confirmation du RDV envoyée sur WhatsApp : texte + 3 fichier(s) ✓ ».

- **Au moindre doute, rien ne part** (contact non vérifié, WhatsApp pas prêt, autre fenêtre restée devant) : une petite fenêtre « RDV fixé ✓ » propose alors le bouton vert **Confirmation du RDV** pour l'envoyer vous-même (Entrée, puis Ctrl + V et Entrée pour les fichiers).
- Si une autre fenêtre passe devant WhatsApp en cours d'envoi, l'application ramène WhatsApp devant, relit le nom de la discussion et continue. Si elle n'y arrive pas, elle s'arrête et dit exactement ce qu'il reste à faire (par exemple « Le texte est parti ; les fichiers attendent dans WhatsApp : appuyez sur Entrée »).
- **Renvoyer plus tard** : fenêtre du prospect (bouton rose **Options**) → tuile **Infos du RDV**.
- L'historique note « Message « Confirmation du RDV » envoyé dans WhatsApp par l'application (texte + 3 fichier(s)) ». Cela veut dire **envoyé depuis ce PC**, pas « reçu » ni « lu ». La mention « à vérifier » apparaît quand l'application n'a pas vu l'envoi à l'écran : regardez la discussion.
- Le **message vocal** est un fichier audio enregistré une fois (`localisation-3-vocal.mp3`, ou m4a, ogg, opus, wav, aac). WhatsApp l'envoie comme un fichier audio à écouter, pas comme une note vocale enregistrée à l'instant.
- Aucun fichier `localisation…` dans le dossier : seul le texte part, et la case le dit avant l'envoi.
- Pour ne pas envoyer cette fois : décochez la case avant de fixer le RDV.
- Rien d'autre n'est envoyé automatiquement, et jamais à un prospect marqué « Ne plus contacter ».

Dans le CRM ouvert dans un navigateur (sans l'application), rien ne part seul : après le RDV, la même petite fenêtre propose le bouton **Confirmation du RDV**.

### Créer ses propres messages (administrateur, dans le CRM)

CRM → **Sales Desk** → **Réglages** → **Messages WhatsApp et centre**. Chaque message a un nom, une situation où il est suggéré, des **fichiers joints** et un texte. Mots remplacés automatiquement :

| Mot | Devient |
|---|---|
| `{prenom}` / `{nom}` | Sara / Sara El Amrani |
| `{rdv}` | demain, samedi 12 décembre à 15h00 |
| `{date}` / `{heure}` | samedi 12 décembre / 15h00 |
| `{agent}`, `{formation}`, `{centre}` | le nom de l'agente, la formation, le nom du centre |
| `{adresse}`, `{maps}`, `{video}` | l'adresse, le lien Google Maps, le lien de la vidéo d'accès |

Une ligne dont la date, l'heure ou le lien est vide est retirée (pas de « à . » envoyé). Exemple de rappel :

```
Bonjour {prenom}, petit rappel : nous vous attendons {rdv} au {centre}.
Merci d'arriver 10 minutes avant {heure}.
Itinéraire : {maps}
```
Fichiers joints : `localisation`

### Les fichiers du centre (dossier « CMCG Médias »)

- L'application lit le dossier **Documents\CMCG Médias** (⚙ → **Médias du centre** → **Ouvrir le dossier**). Déposez-y les fichiers : photo du plan, vidéo d'accès, message vocal, brochure… Vidéo (mp4, mov), image (jpg, png, webp), audio (mp3, m4a, ogg, opus, wav, aac) ou PDF ; 100 Mo maximum par fichier.
- **Nommez-les par usage** : `localisation-1-plan.jpg`, `localisation-2-video.mp4`, `localisation-3-vocal.mp3`, `brochure.pdf`. Ce sont ces fichiers « localisation » qui partent avec la confirmation d'un RDV. Un message dont les fichiers joints valent `localisation` prend tous les fichiers dont le nom **commence** par « localisation », dans l'ordre des noms (5 au maximum).
- **Mêmes fichiers sur tous les PC** : utilisez un dossier partagé (Google Drive pour ordinateur, OneDrive) puis ⚙ → **Changer de dossier** et collez son chemin complet (ex. `G:\Mon Drive\CMCG Médias`).
- Les fichiers ne quittent jamais le PC et ne vont pas au CRM.

## 5. L'écran de l'application

En haut à droite :
- **WhatsApp : à l'écoute · n message(s) entendu(s)** (vert) : la capture automatique fonctionne. Un clic ouvre **Écoute WhatsApp** : chaque message entendu depuis le démarrage (heure, de qui, message, code pub, résultat), le formulaire pour ajouter un contact enregistré avec son numéro, la liste de réglages et le bouton **Mettre l'écoute en pause** (déconseillé). En rouge : voir section 8.
- **CRM synchronisé il y a … min** : la dernière copie envoyée au CRM (automatique toutes les 10 minutes ; les chiffres, toutes les 5 minutes). Un clic montre ce qui part, avec **Synchroniser maintenant**.
- **📷 Capture WhatsApp** : lit la liste des discussions de WhatsApp en un clic, pour rattraper les messages manqués.
- **Importer une liste** : ajoute vos anciennes listes WhatsApp Business (étiquettes « RDV » et « Paid »), voir plus bas.
- **⚙** : réglages (dossier des médias du centre, rappels Windows ; sauvegarde et clé pour l'administrateur).
- **👥 Comptes** (administrateur seulement) et **Se déconnecter**.

**Couleurs** : à côté de la cloche, choisissez **Rose** ou **CMCG** (les couleurs du logo). Le choix reste sur ce PC.

**Aujourd'hui** s'ouvre sur les **Résultats du jour** (nouveaux messages, ont réécrit, contactés, RDV pris, visites, inscriptions), puis les **Prospects du jour**, à traiter en premier, avec un onglet par situation (À contacter, À rappeler, Sans réponse / BV…). **Tous les prospects →** ouvre le tableau complet.

Au-dessus du tableau : les cartes de couleur (vos listes), le bouton **Mode focus** (activé d'office : il masque les prospects non qualifiés) et la flamme 🔥 sur les nouveaux prospects pas encore appelés. La pastille verte **Intro envoyée** marque les prospects à qui vous avez déjà envoyé votre présentation sur WhatsApp (ne leur écrivez pas une deuxième fois). Après un clic sur 💬 WhatsApp, la fenêtre du statut vous attend à votre retour dans l'application.

Le reste est le **Sales Desk** habituel : Aujourd'hui, Agenda, RDV, fenêtre du prospect (bouton rose **Options** : appels, messages, RDV, rappel, note, statut, historique). Le guide du Sales Desk (`SALES_DESK_GUIDE_AGENTS.md`) s'applique tel quel.

**Score des pubs** (onglet **Mes résultats**) : la norme du centre est 1 RDV pour 10 prospects. Un prospect compte quand son sort est connu : RDV, hors cible, pas intéressé, ou contacté depuis 3 jours sans RDV. Les prospects pas encore contactés ne comptent pas ; s'ils attendent depuis plus de 3 jours, le score le signale. Par code pub, le verdict est **Trop tôt**, **Bonne pub**, **À surveiller**, **Mauvaise pub** (beaucoup de hors cible) ou **Suivi à revoir**.

**RDV déjà fixé** : pour l'annuler, le reporter, classer le prospect, cocher « Ne plus contacter » ou noter « Venu au centre » avant le jour du RDV, l'application demande **pourquoi**. L'explication est obligatoire pour tout le monde sur ce PC, la session de l'administrateur comprise. Elle part au CRM avec la copie du prospect.

## 6. La journée de l'agente (11:00 → 20:00)

**11:00 : en arrivant**
1. Ouvrez **CMCG Agent** (icône du bureau) et l'application **WhatsApp**.
2. Vérifiez les deux pastilles vertes : « WhatsApp : à l'écoute » et « CRM synchronisé ».
3. **Capture du matin** (messages reçus pendant la nuit) :
   - dans WhatsApp, cliquez sur le filtre **Non lues** ;
   - dans CMCG Agent, **📷 Capture WhatsApp** : la liste est lue tout de suite. WhatsApp peut rester derrière ou réduit ;
   - **la toute première fois** : l'application montre la fenêtre WhatsApp ; tracez à la souris un cadre autour de la **liste des discussions** (sous la recherche et les filtres), puis **Enregistrer ce cadre**. C'est retenu pour les fois suivantes (**Recadrer** pour le refaire) ;
   - faites défiler la liste WhatsApp, puis **Capturer encore**, jusqu'en bas : tout s'ajoute au même tableau ;
   - vérifiez le tableau, puis **Ajouter / mettre à jour**.
   - Si la capture automatique ne marche pas : touches **Windows + Maj + S**, sélectionnez la liste des discussions, puis **Ctrl + V** dans la fenêtre de capture.

**Pendant la journée**
- Les nouveaux prospects arrivent seuls dans **Aujourd'hui**. Appelez ou écrivez, notez le résultat, fixez les RDV.
- Activez les **rappels Windows** (⚙ → Activer les rappels Windows) pour être prévenue des rappels et des RDV.

**Vers 15:00 et avant de partir (19:45)** : refaites une capture de la liste des discussions du jour.

**Lire le tableau de capture**

| Type | Signification | Que faire |
|---|---|---|
| 🟢 Nouveau | Numéro inconnu | Laisser coché : il sera ajouté |
| 🔵 Déjà dans votre liste | Numéro connu | Coché = « il a réécrit » : il revient dans Aujourd'hui (seulement si rien ne s'est passé depuis 24 h). Si vous lui avez écrit depuis l'application dans les 24 h, la case est décochée : cochez seulement s'il a répondu. |
| 🟠 Nom seulement | Contact enregistré, le numéro n'est pas visible | Ouvrez la discussion, lisez le numéro, tapez-le dans la case |
| 🔴 À vérifier | Numéro mal lu ou étranger | Corrigez le numéro ou décochez |

Les captures sont lues **sur le PC** puis effacées. Rien n'est envoyé au CRM.

**Code pub (« Ref: »)** : le mot qui suit « Ref: » dans le message d'accueil de la pub devient le code pub du prospect, tout seul (écoute WhatsApp et capture). Un prospect arrivé PC éteint, sans code : ouvrez sa fenêtre, puis **Lire la Ref (code pub)**. L'application ouvre sa discussion WhatsApp, vérifie que c'est bien lui et lit la Ref à l'écran ; elle ne clique et n'écrit rien. Conseil : mettez « Ref: A7 » au **début** du message d'accueil, la capture le voit même quand WhatsApp coupe l'aperçu.

La capture lit la fenêtre de l'application WhatsApp (elle peut être derrière d'autres fenêtres ou réduite).

### Importer ses anciennes listes WhatsApp (étiquettes « RDV » et « Paid »)

À faire une fois, au moment où vous reliez votre WhatsApp. Les personnes importées vont dans **leurs propres listes** : elles ne se mélangent pas avec les nouveaux prospects.

1. **Importer une liste** (en haut à droite) → choisissez **Anciens RDV** ou **Anciens clients (payé)**. Si votre étiquette a un autre nom, corrigez-le dans la case. **Commencer**.
2. Dans **WhatsApp Business**, affichez l'étiquette (filtre en haut de la liste des discussions, ou Menu ⋮ → Étiquettes). L'application lit l'écran.
3. Faites défiler la liste dans WhatsApp, puis **Lire la suite**, jusqu'à la dernière discussion.
4. **Contacts enregistrés sous un nom** : WhatsApp n'affiche pas leur numéro. Donnez le fichier des contacts de votre téléphone (Android : Contacts → ⋮ → Exporter → fichier .vcf, puis envoyez-le sur le PC ; ou contacts.google.com → Exporter → CSV Google). L'application y cherche les noms. Ce qu'elle ne trouve pas, tapez le numéro ou décochez. Le fichier est lu puis oublié.
5. **Vérifier** : le résumé dit combien seront ajoutés, combien sont déjà dans votre liste, combien sont ignorés. Puis **Confirmer l'import**. Faites la même chose pour l'autre étiquette.

Ensuite :
- Deux cartes apparaissent : **Anciens RDV** et **Anciens clients**. Ces personnes ne sont **jamais** proposées par PROSPECT SUIVANT et ne comptent pas dans les chiffres du jour. La recherche les trouve.
- Quelqu'un qui est déjà votre prospect n'est pas ajouté une deuxième fois : il garde son statut et reçoit seulement la mention « + ancien client » ou « + ancien RDV ».
- Aucun RDV n'est créé (la date est inconnue) et « payé » reste **déclaré** : aucun paiement n'est enregistré.
- Dès que vous faites quelque chose pour une de ces personnes (statut, rappel, RDV), ou qu'elle vous réécrit, elle revient dans vos listes de travail.
- Une erreur ? **Importer une liste** → **Annuler cet import** : les personnes ajoutées par cet import et pas encore travaillées sont retirées.
- Elles sont copiées dans le CRM avec vos autres prospects (marquées anciens RDV / anciens clients), mais ne comptent jamais comme nouveaux contacts.

## 7. Ce qui part au CRM

**Toutes les 10 minutes, la copie des prospects** : chaque prospect (nom, numéro, premier message, statut, qualification, notes, historique), avec ses rappels et ses RDV, sous l'agente de son compte. Seulement ce qui a changé ; tout est renvoyé une fois par jour. Sans Internet, rien n'est perdu : l'envoi reprend seul. Dans le CRM, ces prospects portent la pastille **PC** et se lisent sans pouvoir être modifiés (sauf la vérification d'une inscription par l'administrateur) : ils se travaillent dans CMCG Agent. Ils ne sont jamais envoyés à Meta.

**Toutes les 5 minutes, les chiffres**, par jour et par code pub : nouveaux contacts (automatiques, par capture, manuels), contacts qui ont réécrit, premiers contacts, appels notés et joints, clics d'appel et WhatsApp, RDV, visites, absences, inscriptions déclarées, motifs de perte, délai moyen de première réponse (heures d'ouverture). S'y ajoutent l'état de l'écoute et la liste du moment (prospects ouverts, rappels en retard).

Jamais : les mots de passe, les captures d'écran, les fichiers du centre, le texte des messages envoyés par l'application. Les anciennes listes WhatsApp importées ne comptent pas comme nouveaux contacts.

Dans le CRM, l'administrateur voit ces chiffres dans **Agent reports**. Les RDV, visites et inscriptions s'ajoutent aussi aux **Outcomes** (sans nom ni téléphone), au score qualité de chaque pub et au score de closing de l'agente. Une inscription déclarée par l'agente **n'est pas un paiement** : le paiement reste enregistré dans Groupes & paiements.

**Score des pubs et RDV modifiés.** Dans **Agent reports**, deux cartes se calculent à partir de la copie des prospects. **Ads score** : le verdict global, par code pub et par agente, avec une alerte quand une agente classe nettement plus de prospects « hors cible » que les autres. **RDV changed after booking** : par agente, les RDV fixés, encore prévus, dont le jour est passé sans résultat, venus, absents, annulés et reportés ; puis chaque RDV annulé ou modifié, avec la raison écrite par l'agente. Le nom cité dans la fenêtre « pourquoi » (Jawad au départ) se change dans le CRM : Sales Desk → Réglages → Administrateur. « Venu au centre » et « Non présenté » restent la parole de l'agente : comparez avec le registre du centre.

### Mises à jour (⚙ → *Check for updates*)

Plus besoin de porter un fichier d'un PC à l'autre. Dans ⚙, **Check for updates** regarde la dernière version publiée sur la page GitHub du projet (jamais sur le serveur du CRM).
- Même version : « This PC is up to date ». Rien à télécharger.
- Version plus récente : **Download and install**. L'application télécharge, vérifie la signature, s'installe et redémarre seule en quelques secondes. Chacun se reconnecte. Les prospects, les réglages et la clé ne changent pas.
- N'importe quel compte du PC peut lancer la mise à jour. Internet est nécessaire.

**Publier une version (administrateur, sur le PC de développement)** : monter le numéro `version` dans `agent-app/package.json`, enregistrer (commit), puis `node agent-app/release.js --publish`. La commande construit le zip, le signe et crée la release GitHub `agent-vX.Y.Z`. Sans `--publish`, rien ne quitte le PC. La clé de signature `dist\keys\update-signing-key.pem` reste sur ce PC, hors de Git : gardez-en une copie en lieu sûr. Sans elle, il faudra réinstaller à la main sur chaque PC.

## 8. Problèmes fréquents

| Ce que vous voyez | Solution |
|---|---|
| **WhatsApp : écoute arrêtée** (rouge) | Revoir la section 3 (notifications WhatsApp et Windows), puis fermer et rouvrir CMCG Agent. En attendant, faites des captures. |
| Pastille verte mais **rien n'apparaît** dans Écoute WhatsApp après un message test | Lisez la ligne « n notification(s) WhatsApp » : 0 = activez les notifications et les aperçus dans WhatsApp, et WhatsApp dans les notifications Windows (section 3). Vérifiez aussi que la fenêtre WhatsApp n'était pas au premier plan au moment du test. |
| **Écoute indisponible sur ce PC** | Ce Windows ne donne pas accès aux notifications : travaillez avec les captures (3 fois par jour minimum) et prévenez l'administrateur. |
| **CRM injoignable : envoi en attente** | Vérifiez Internet. L'envoi reprend seul ; aucune donnée n'est perdue. |
| **Clé refusée par le CRM** | La clé a été remplacée ou révoquée. L'administrateur crée une nouvelle clé dans le CRM, se connecte en **admin** sur le PC, puis ⚙ → **Changer de clé**. |
| Mot de passe oublié | L'administrateur se connecte en **admin** → **👥 Comptes** → **Mot de passe** à côté de l'agente. |
| **Trop d'essais : réessayez dans une minute** | 5 mauvais mots de passe de suite : attendez une minute. |
| L'écran de connexion revient | Normal après un redémarrage du PC ou de l'application, ou 12 h sans activité : reconnectez-vous. |
| **Application arrêtée : relancez « CMCG Agent »** | Double-cliquez sur l'icône CMCG Agent du bureau. |
| Un numéro mal lu sur une capture | La case du numéro se corrige avant d'ajouter. Gardez le zoom normal de WhatsApp. |
| **WhatsApp n'est pas ouvert sur ce PC** (capture) | Ouvrez l'application WhatsApp (elle peut rester derrière ou réduite). |
| **Aucune discussion reconnue** (capture) | Affichez la liste des discussions (filtre « Non lues »). Si WhatsApp a changé de taille ou d'écran : **Recadrer**. |
| La fenêtre demande « Ouvrir WhatsApp ? » | Cochez **Toujours autoriser**, puis **Ouvrir**. |
| **« Une autre fenêtre est passée devant WhatsApp : rien n'a été envoyé »** (confirmation du RDV) | Le RDV est bien enregistré. Envoyez la confirmation avec le bouton vert de la petite fenêtre, ou plus tard avec **Options** → **Infos du RDV**. Pendant l'envoi automatique, ne cliquez nulle part. |
| La confirmation part **sans fichiers** | Le dossier des médias n'a aucun fichier dont le nom commence par `localisation` (⚙ → **Ouvrir le dossier**). |
| Le fichier ne se colle pas dans WhatsApp | Cliquez dans la zone de saisie de la discussion, puis **Ctrl + V**. Sinon : ⚙ → **Ouvrir le dossier** et faites glisser le fichier dans la discussion. |
| « Aucun fichier … dans le dossier des médias » | Le message attend des fichiers dont le nom commence par ce mot : renommez-les ou corrigez « Fichiers joints » dans le CRM. |
| Le message suggéré n'a pas les bons liens ou la bonne adresse | L'administrateur corrige **Messages WhatsApp et centre** dans le CRM, puis **CRM synchronisé** → **Synchroniser maintenant** sur le PC. |
| L'administrateur voit « Silent since … » | Le PC est éteint, en veille, l'application est fermée ou il n'y a pas Internet. |

Journal technique (pour l'administrateur) : `%LOCALAPPDATA%\CMCG-Agent\agent.log`.

## 9. Sauvegardes, changement de PC

Les prospects d'une agente existent en **trois endroits** :

1. **Sur le PC** : une sauvegarde par heure (gardée 48 h) et une par jour (gardée 30 jours) dans `%LOCALAPPDATA%\CMCG-Agent\backups`.
2. **Hors de l'application, chaque jour** : dans `Documents\CMCG Agent - Sauvegardes` (dans OneDrive si le dossier Documents y est synchronisé), deux fichiers réécrits chaque heure : `cmcg-agent-AAAA-MM-JJ.json` (pour restaurer) et `cmcg-agent-prospects-AAAA-MM-JJ.csv` (s'ouvre dans Excel). 60 jours gardés. ⚙ → **Sauvegardes** montre le dossier et l'heure de la dernière.
3. **Dans le CRM** : la copie envoyée toutes les 10 minutes. CRM → **Agent reports** → **Laptop app keys** : **Prospects (Excel)** et **Backup (.json)** pour chaque agente.

**Restaurer ou changer de PC (rien à copier à la main)** :

1. Dans le CRM, **Agent reports** → **Replace key** pour l'agente (l'ancienne clé est refusée aussitôt), puis préparez son zip : `agent-app\pack.ps1 -Agent souad -KeyFile dist\keys\souad.txt` avec la nouvelle clé.
2. Installez ce zip sur le nouveau PC : l'application se connecte et **récupère toute seule depuis le CRM** les prospects, rappels et RDV que ses PC avaient envoyés.
3. L'agente recrée son accès **avec le même nom d'utilisateur** : ses prospects sont à nouveau les siens.
4. Pour compléter avec un fichier (par exemple les 10 dernières minutes, ou ses messages rapides) : admin → ⚙ → **Importer une sauvegarde** → choisissez le `.json` du jour (dossier Sauvegardes de l'ancien PC, ou **Backup (.json)** du CRM).

**Récupérer depuis le CRM** et **Importer une sauvegarde** n'effacent jamais rien : les prospects manquants sont ajoutés, ceux déjà présents gardent leur version la plus récente.

- **Même PC, nouvelle clé** (clé remplacée ou révoquée par erreur) : admin → ⚙ → **Changer de clé**, collez la nouvelle clé de la même agente. Les données du PC restent.
- **PC perdu ou volé** : **Revoke** ou **Replace key** dans le CRM (Agent reports → Laptop app keys). Le PC perdu ne peut plus rien envoyer ni lire.
- Les **messages rapides** des agentes sont dans les sauvegardes du PC (fichiers 1 et 2), pas dans le CRM.
- Les **fichiers du centre** (dossier CMCG Médias) ne sont dans aucune sauvegarde : gardez les originaux (ou un dossier partagé Drive / OneDrive).
- Les sauvegardes téléchargées ne contiennent pas les mots de passe : après une restauration, l'admin donne un nouveau mot de passe (**👥 Comptes** → **Mot de passe**) ou l'agente recrée son accès.
