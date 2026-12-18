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

> **Confidentialité.** Les prospects se travaillent **sur le PC de l'agente**. Le CRM en garde une copie que l'administrateur consulte **sans pouvoir la modifier**. Ne partent jamais au CRM : les mots de passe, les captures d'écran, les fichiers du centre et le texte des messages envoyés par l'application et les mots des messages non lus (le CRM en reçoit le nombre et l'heure). Dans l'application, la pastille « CRM synchronisé » montre ce qui part.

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

Trois boutons sur chaque prospect : 📞 **Appeler** (carte SIM), 📞 **WA** / **Appel WhatsApp**, et 💬 **WhatsApp** (discussion). Avec le téléphone branché en USB, la discussion s'ouvre **sur le téléphone**, pas dans WhatsApp sur le PC.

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

### Nouveau prospect : la fenêtre « Appeler maintenant »

Dès qu'un nouveau prospect écrit sur WhatsApp et que vous êtes libre, une grande fenêtre passe **devant tous les autres programmes**, avec un son : qui a écrit, depuis combien de temps (l'horloge tourne), et trois réponses.

- **Appeler maintenant** (le grand bouton, ou la touche **Espace**, même si vous êtes dans un autre programme) : l'appel WhatsApp part, par le téléphone branché en USB quand il est activé, sinon par WhatsApp sur le PC. La fenêtre du résultat s'ouvre dans CMCG Agent. Avec le téléphone, comptez 7 à 15 secondes avant la sonnerie.
- **Appel normal (carte SIM)** (le petit bouton, ou la touche **Entrée**), quand le téléphone est branché en USB : l'appel part par la carte SIM.
- **Dans 5 min** : la fenêtre revient dans 5 minutes.
- **Fermer** (ou Échap) : plus de fenêtre pour ce prospect. Il reste dans **Aujourd'hui**.

À savoir :
- Seulement pour un prospect que **personne n'a encore contacté**, arrivé depuis moins de 2 heures. Rien n'est appelé sans votre clic ou votre touche (Espace, Entrée).
- La fenêtre attend si vous êtes en appel sur le téléphone, en train d'enregistrer un vocal, ou dans une fenêtre de l'application (statut, RDV, message). Elle attend aussi une pause quand vous tapez au clavier, pour qu'un Espace destiné à un autre programme ne lance pas d'appel.
- Sans réponse, elle se ferme après 45 secondes et revient 5 minutes plus tard, 3 fois au plus.
- **Votre série** : vos réponses « Appeler maintenant » à la suite. « Dans 5 min » et « Fermer » la remettent à zéro ; une fenêtre restée sans réponse, non. Après un appel, un écran « bravo » dit en combien de temps vous avez appelé.
- L'appel lancé **ne prouve pas** que la personne a répondu : notez le résultat, comme toujours.

**Le classement du jour.** Les agentes sont classées par la **part** de leurs nouveaux prospects appelés tout de suite (pas par le nombre : toutes ne reçoivent pas autant de prospects). C'est votre **première** réponse à la fenêtre d'un prospect qui compte ; une fenêtre restée sans réponse ne compte ni pour ni contre. À égalité de part, celle qui a le plus d'appels immédiats est devant. Le classement repart de zéro chaque jour.
- En haut de l'application, la pastille **Classement : 2e sur 3 · 83 %** ; un clic montre toute la liste.
- Dans la fenêtre : votre place et ce qu'il faut pour monter (« Encore 2 appels immédiats pour prendre la 1re place »).
- L'administrateur voit le même classement dans le CRM : **Agent reports** → **"Call now" ranking**.

**Réglages** (⚙ → *New lead: "call now" window*, en anglais) : *Turn off* / *Turn on* pour ce PC ; *Show the window (test: no call)* pour la voir sans appeler personne ; *Sound of a new lead* pour choisir un autre son (un fichier wav, mp3, m4a, wma ou aac de ce PC, 5 Mo au plus), revenir au son de l'application, ou couper le son.

### Rappel programmé : la fenêtre « C'est l'heure de rappeler »

Quand vous choisissez **À rappeler** avec une heure (dans 30 min, demain 15h00, une date…), l'application s'en souvient pour vous. À l'heure dite, la même grande fenêtre que pour un nouveau prospect passe **devant tous les autres programmes**, avec un son : qui rappeler, l'heure prévue, votre note.

- **Rappeler maintenant** (le grand bouton) : l'appel part comme votre dernier appel à ce prospect (WhatsApp, ou appel normal par le téléphone). Avec le téléphone branché, un petit bouton propose l'autre façon d'appeler. Les touches sont toujours les mêmes : **Espace** = appel WhatsApp, **Entrée** = appel normal. La fenêtre du résultat s'ouvre dans CMCG Agent.
- **Dans 5 min** ou **Dans 10 min** : le rappel est déplacé, la fenêtre revient à ce moment-là.
- **Autre durée** : 15 min, 30 min, 1 h, ou le nombre de minutes que vous tapez (24 h au plus), puis **OK**.
- **Fermer** (ou Échap) : plus de fenêtre pour cette heure. Le rappel **reste** dans votre liste « À rappeler ».

À savoir :
- Reporter depuis la fenêtre déplace vraiment le rappel : la liste « À rappeler » montre la nouvelle heure.
- La fenêtre attend si vous êtes en appel, en train d'enregistrer un vocal, ou dans une fenêtre de l'application. Sans réponse, elle se ferme après 45 secondes et revient 5 minutes plus tard, 3 fois au plus.
- Un rappel en retard de plus de 2 heures n'ouvre plus de fenêtre : il est dans « Rappels en retard ».
- Ces réponses ne comptent ni dans votre série ni dans le classement.
- **Réglages** (⚙ → *Callback: "time to call back" window*, en anglais) : *Turn off* / *Turn on* pour ce PC ; *Show the window (test: no call)* pour la voir sans appeler personne.

### Raccrocher depuis le PC : la touche Espace

Pendant un appel, une petite fenêtre **Appel en cours** reste en bas de l'écran, devant les autres programmes, avec un bouton rouge **Raccrocher**. Le même bouton rouge apparaît en haut de l'application.

- La touche **Espace** raccroche, appel normal ou appel WhatsApp.
- Si vous êtes en train d'**écrire** (une note, une recherche, un message), Espace écrit un espace et ne raccroche pas : cliquez sur le bouton rouge. La touche ne marche pas non plus pendant les 2 à 3 premières secondes, pour ne pas couper l'appel que vous venez de lancer.
- En mode **PC**, l'application clique sur le bouton rouge de la fenêtre d'appel de WhatsApp. Si elle ne le trouve pas, elle le dit : raccrochez dans WhatsApp.
- La croix ferme la petite fenêtre ; l'appel continue.

La petite fenêtre ne gêne pas le travail :
- dans l'application, elle laisse la place au bouton rouge de la page ;
- devant vos conversations WhatsApp, elle est plus petite, en bas de la liste des discussions, jamais sur la case où vous écrivez. La touche Espace y écrit toujours un espace : pour raccrocher, cliquez sur le bouton rouge ;
- devant la fenêtre d'appel de WhatsApp, elle passe en haut de l'écran ;
- vous pouvez la déplacer avec la souris : elle reste où vous la mettez.

### Un ancien prospect vous réécrit : la petite fenêtre dans le coin

Quand un prospect de votre liste revient sur WhatsApp (après un jour ou plus sans échange, une ancienne discussion, ou une réponse à votre intro), une petite fenêtre s'affiche dans le coin de l'écran : son nom, son statut, depuis quand vous ne vous étiez plus parlé, son message.

- **Répondre** : sa conversation s'ouvre dans WhatsApp sur le PC.
- **Appeler** : l'appel part comme d'habitude.
- Un clic sur le **nom** : son statut s'ouvre dans CMCG Agent.
- La **croix**, ou 25 secondes sans réponse : elle part. Le prospect reste en haut de la liste avec son message.

À savoir :
- Elle ne prend jamais le clavier : ce que vous êtes en train d'écrire continue.
- Elle attend si vous êtes en appel ou dans une fenêtre de l'application.
- Dans une conversation en cours, pas de fenêtre à chaque message : le prospect remonte dans la liste, avec le nombre de messages non lus.
- **Réglages** (⚙ → *Messages: "wrote again" window*, en anglais) : *Turn off* / *Turn on* pour ce PC ; *Show the window (test)* pour la voir sans rien ouvrir.

### La dernière personne contactée est en haut, même depuis WhatsApp

La liste est triée comme celle de WhatsApp. Vous écrivez ou appelez un prospect **directement dans WhatsApp sur le PC, ou sur le téléphone** : il passe en haut de votre liste, vous changez son statut sans le chercher.

Pour cela, l'application **lit la liste des discussions de WhatsApp sur ce PC** (WhatsApp y montre les mêmes discussions que sur le téléphone) :
- elle lit seulement : elle ne clique pas, n'écrit pas, n'ouvre rien ;
- elle ne garde que l'heure, et seulement pour les prospects de votre liste. Vos autres contacts ne sont ni gardés ni envoyés ;
- ce n'est jamais compté comme un appel ni comme un résultat : le statut reste à vous de le choisir ;
- un message lu dans WhatsApp n'est plus compté comme non lu ici ;
- WhatsApp doit être **ouvert** sur le PC (il peut être réduit) et connecté au compte.

Avec le téléphone branché, un **appel normal composé sur le téléphone** à un prospect de la liste est vu aussi : la fenêtre du résultat vous attend après l'appel.

**Réglages** (⚙ → *WhatsApp: last conversations on top*, en anglais) : ce que l'application voit en ce moment, et *Turn off* / *Turn on*.

### Téléphone ou PC : le bouton dans la barre

En haut de l'écran des prospects, le bouton **Téléphone | PC** choisit par où passent les appels et les messages, pour ce PC seulement :

- **Téléphone** : par le téléphone branché avec le câble USB. Le son reste sur le téléphone et son casque.
- **PC** : par WhatsApp pour Windows, avec le casque branché au PC (WhatsApp pour Windows doit être relié au compte WhatsApp de l'agent : WhatsApp du téléphone > Appareils connectés). Seuls les appels WhatsApp passent par le casque du PC ; un appel normal (carte SIM) reste sur le téléphone.

Si le téléphone est débranché en mode Téléphone, un bouton rouge **Téléphone débranché : reconnecter** apparaît à côté. Rebranchez le câble : il est retrouvé tout seul en quelques secondes. Sinon, cliquez sur ce bouton.

### Appel entrant : la fenêtre « Le téléphone sonne »

Avec le téléphone branché en USB, quand il **sonne** (appel normal ou appel WhatsApp), une grande fenêtre bleue passe **devant tous les autres programmes** : le nom du prospect, son numéro, son statut et sa formation s'il est dans votre liste ; sinon le numéro seul.

- **Répondre** (le grand bouton, ou la touche **Espace**) : le téléphone décroche. Vous parlez dans le casque du téléphone, comme d'habitude.
- **Refuser** : le téléphone coupe l'appel.
- La **croix** (ou Échap) : la fenêtre part, le téléphone continue de sonner.

Ensuite :
- **Appel décroché** (depuis le PC ou sur le téléphone lui-même) : la fenêtre du résultat du prospect s'ouvre dans CMCG Agent. Notez le résultat après l'appel.
- **Appel manqué** : c'est écrit dans l'historique du prospect, et il passe dans « À rappeler » tout de suite (la fenêtre « C'est l'heure de rappeler » arrive).
- **Appel refusé** : pareil, mais le rappel est prévu 10 minutes plus tard.
- **Quelqu'un qui n'est pas dans votre liste** : il est ajouté à vos prospects (« Appel entrant »). S'il a été manqué, c'est un nouveau prospect, avec sa fenêtre « Appeler maintenant ».

À savoir :
- Un RDV ou une inscription garde son statut : seul le rappel est ajouté.
- Pendant que le téléphone sonne, les autres fenêtres (nouveau prospect, rappel) laissent la place ; elles reviennent après.
- Le son de l'appel reste sur le téléphone et son casque : le PC ne sonne pas.
- **Réglages** (⚙ → *Incoming calls: "the phone rings" window*, en anglais) : *Turn off* / *Turn on* pour ce PC ; *Show the window (test: no call)* pour la voir sans appel.

### Téléphone branché en USB : tout part par le téléphone

Quand ⚙ → *Calls through the phone* est activé, les **messages** partent eux aussi par le téléphone : le message d'un RDV, vos messages rapides, les messages et les fichiers du centre, « Infos du RDV », la localisation. **WhatsApp ne s'ouvre plus sur le PC** et rien ne bouge à l'écran : vous continuez à travailler.

- **Un clic envoie.** Dans la fenêtre d'un prospect, sur les cartes d'Aujourd'hui et dans les messages rapides, un clic sur un message ou un fichier suffit. Un message vert le confirme : *envoyé sur WhatsApp par le téléphone ✓*.
- **Ne touchez pas le téléphone** pendant les quelques secondes de l'envoi (plus longtemps pour une vidéo).
- **Les fichiers restent sur le PC** : ils sont copiés vers le téléphone par le câble, jamais pris dans la galerie.
- **Un texte déjà écrit dans la discussion** sur le téléphone (un brouillon) ? Rien ne part, et l'application le dit : envoyez-le ou effacez-le sur le téléphone, puis recliquez.
- **Un fichier n'est noté « envoyé » que si l'application le voit arriver dans la discussion.** Sinon elle vous dit de regarder sur le téléphone : s'il manque, envoyez-le de là.
- Téléphone verrouillé, débranché, ou une question à l'écran du téléphone : rien ne part, le message dit quoi faire.
- Pour revenir à WhatsApp sur le PC : ⚙ → *Calls through the phone* → *Messages* → *Send with WhatsApp on this PC instead*.

### Messages prêts (WhatsApp)

Dans la fenêtre d'un prospect (bouton rose **Options** au bout de sa ligne), partie **Envoyer sur WhatsApp** :

- **Le bouton vert** est le message qui convient maintenant à ce prospect : premier message, appel sans réponse, confirmation du RDV, rappel du RDV (la veille ou le jour même), RDV manqué, relance. Il change tout seul selon la situation et n'est plus proposé une fois ouvert. Le même bouton apparaît sur les cartes d'**Aujourd'hui** et sur **PROSPECT SUIVANT**.
- Un clic ouvre la discussion dans WhatsApp avec le texte **déjà écrit** : prénom, jour et heure exacts du RDV (« demain, samedi 12 décembre à 15h00 »), adresse, liens. Relisez, modifiez si besoin, puis appuyez sur **Entrée**. Un seul message part tout seul : le message d'un RDV (voir plus bas). **Avec le téléphone branché en USB**, c'est différent : un clic envoie le message par le téléphone (voir au-dessus).
- **Si le message a des fichiers joints** (ligne « + 2 fichier(s) joint(s) » sous le texte) : au même clic, les fichiers sont copiés. Dans WhatsApp : **Entrée** (le texte part), puis **Ctrl + V** (les fichiers apparaissent) et **Entrée**.
- **Autres messages** : tous les messages. **📍 Localisation** : adresse, lien Google Maps et lien de la vidéo d'accès en un seul message. Les boutons 🖼️ 🎬 📎 envoient un seul fichier du centre (Ctrl + V puis Entrée). **Copier le numéro** : pour le coller ailleurs.
- La première fois, la fenêtre CMCG Agent demande **« Ouvrir WhatsApp ? »** : cochez **Toujours autoriser** puis cliquez sur **Ouvrir**.
- L'historique du prospect note « Message … ouvert dans WhatsApp » : cela ne prouve pas que le message a été envoyé.
- Les textes, l'adresse et les liens viennent du CRM (réglés par l'administrateur). Le PC les reçoit dans l'heure, ou tout de suite avec **CRM synchronisé** → **Synchroniser maintenant**.

### Listes des formations et des niveaux (crayons à côté des titres de colonne)
Niveau, Formation et Ville se choisissent dans une liste : un clic pour choisir, un clic pour changer (plus de texte libre). Le crayon ✎ à côté de « Formation » (ou ⚙ → *Edit course list*) ouvre la liste des formations de ce PC : ajouter, retirer, renommer, changer l'ordre, puis *Save*. Pas besoin de nouvelle installation. Liste de base : RH, RH Executive, Compta, Compta complète, Cours de soutien. Le crayon à côté de « Niveau / Étude » (ou ⚙ → *Edit level list*) fait la même chose pour les niveaux : la liste du CRM tant que le PC n'a pas la sienne ; « Sans niveau » reste toujours (ce choix classe le prospect non qualifié). Les prospects déjà saisis gardent leur formation et leur niveau. La fenêtre ⚙ des réglages est en anglais.

### Mes statuts (fenêtre des statuts → « Mes statuts »)
Chacun peut créer ses propres statuts (ex. « Vient avec une amie ») : fenêtre des statuts → *Nouveau statut* / *Modifier*, ou ⚙ → *Edit my statuses*. Un nom et une relance (aucune, 1 jour… 1 mois). Un clic sur ce statut met l'étiquette sur le prospect, qui reste « En discussion » dans la liste, et crée la relance. Les vrais statuts du CRM (RDV, BV, Inscrit…) et les envois à Meta ne changent pas. Tout autre résultat (RDV, sans réponse…) enlève l'étiquette.

**L'ordre dans la fenêtre du statut** : les résultats de l'appel, puis **Ne se qualifie pas**, puis **Mes statuts**, puis une ligne de petits boutons. Tout tient à l'écran, sans faire défiler. **Rien n'a changé ?** (elle était « Sans réponse » et ne répond toujours pas) : fermez la fenêtre, avec **Rien n'a changé**, la touche **Échap** ou la croix. Rien n'est noté, le statut reste le même.

### Mes messages rapides (bouton ✈ sur la ligne)

Chaque agente crée **ses propres messages** : ceux qu'elle envoie souvent (localisation, horaires, prix, documents à apporter…).

- Bouton bleu **✈** au bout de la ligne d'un prospect (ou **Messages** sur les cartes d'Aujourd'hui) : **un bouton par message**, les vôtres puis ceux du centre, tous sur un seul écran, avec le début du texte tel qu'il partira (prénom, RDV, adresse déjà remplis).
- **Un clic sur un message l'envoie.** Téléphone branché en USB : le téléphone l'envoie sur WhatsApp (le texte, puis les fichiers copiés depuis ce PC). Sans téléphone : l'application ouvre la discussion du prospect dans WhatsApp sur le PC, vérifie que c'est bien lui, colle le texte et les fichiers puis envoie ; ne touchez ni la souris ni le clavier pendant ce temps. Rien ne part sans ce clic.
- **＋ Nouveau message** : un nom, un texte (mêmes mots remplacés que les messages du centre : `{prenom}`, `{adresse}`, `{maps}`, `{video}`…) et jusqu'à 5 fichiers du dossier CMCG Médias à joindre.
- **Modifier mes messages** : l'écran pour **modifier**, **supprimer** ou **changer l'ordre**. Les flèches montent ou descendent un message d'une place, et la poignée le fait glisser où vous voulez. Vos messages et ceux du centre ont chacun leur ordre. Les boutons de la fenêtre du statut suivent le même ordre.
- L'historique du prospect note le nom du message envoyé. Les messages sont gardés sur le PC, par agente.
- **Vidéo de localisation** (dans un message, sous « À joindre ») : joint la vidéo d'accès de ce PC, après le texte. Elle se relie une fois par PC : ⚙ → **Location video** → *Choose video…* (ou *Paste a path*). Fichier mp4, mov, m4v ou 3gp, 100 Mo au plus. Si la vidéo n'est pas reliée, ou si le fichier a été déplacé, **rien ne part** et l'application le dit : reliez-la à nouveau.

### Message du RDV : choisi, modifié, envoyé tout seul

**D'abord la formation.** La fenêtre **Fixer un RDV** commence par **1 La formation** : cliquez sur celle qui intéresse le prospect (celle de sa fiche est déjà choisie). Tant qu'aucune formation n'est choisie, le bouton du bas affiche **Choisissez la formation**. Puis le jour, puis l'heure.

**Le bon message tout seul.** Pour qu'une formation ait son propre message, créez un message rapide dont le **nom contient le nom de la formation** : « RDV RH », « RDV Compta complète ». Il est alors proposé d'office pour les RDV de cette formation. Sinon l'application propose ce que vous avez envoyé la dernière fois pour cette formation, puis la **Confirmation du RDV**.

Sous la note, le cadre vert **Message envoyé une fois le RDV fixé** :

- **La liste** choisit le message : celui de la formation (voir ci-dessus), **Confirmation du RDV**, un autre message du centre, un de **vos messages rapides**, ou **Ne rien envoyer**. Votre choix est retenu sur ce PC, pour cette formation.
- **Sous la liste** : le texte tel que le prospect le lira, avec le jour et l'heure choisis, et ce qui part avec (fichiers, vidéo de localisation).
- **Modifier le texte** : changez le texte pour ce RDV seulement. Les mots entre accolades (`{rdv}`, `{prenom}`, `{adresse}`, `{maps}`) sont toujours remplacés. Le message d'origine ne change pas.
- Le bouton **Fixer le RDV** reste toujours visible en bas de la fenêtre : rien à faire défiler.

Dès le clic sur **Fixer le RDV**, une petite fête (confettis, date du RDV, nombre de RDV du jour) s'affiche deux secondes, puis le message part.

**Téléphone branché en USB** : c'est le **téléphone** qui envoie. WhatsApp ne s'ouvre pas sur le PC.

1. le téléphone ouvre la discussion du prospect avec le texte ; l'application vérifie que c'est bien ce texte qui attend, puis touche « envoyer » ;
2. chaque fichier (ceux du dossier des médias dont le nom commence par `localisation`, la vidéo de localisation) est copié du PC vers le téléphone par le câble, puis partagé dans cette discussion.

Un message vert confirme, par exemple : *« Confirmation du RDV » envoyé sur WhatsApp par le téléphone : texte + 2 fichier(s) ✓*. Si le téléphone n'a pas pu envoyer, une petite fenêtre « RDV fixé ✓ » dit pourquoi et propose **Réessayer par le téléphone** ou **Ouvrir WhatsApp sur ce PC**. Le RDV, lui, est toujours enregistré.

**Sans téléphone branché** : l'application envoie par WhatsApp sur le PC.

1. elle ouvre la discussion du prospect dans WhatsApp et vérifie à l'écran que c'est bien lui, comme pour l'appel en un clic ;
2. elle colle le texte du message et appuie sur Entrée ;
3. elle colle les fichiers, attend l'aperçu de WhatsApp, puis appuie sur Entrée.

Comptez 10 à 20 secondes. **Ne touchez ni la souris ni le clavier pendant ce temps** : les touches vont à la fenêtre qui est devant.

- **Au moindre doute, rien ne part** (contact non vérifié, WhatsApp pas prêt, autre fenêtre restée devant) : la petite fenêtre « RDV fixé ✓ » propose alors d'ouvrir WhatsApp avec le message pour l'envoyer vous-même (Entrée, puis Ctrl + V et Entrée pour les fichiers).
- Si une autre fenêtre passe devant WhatsApp en cours d'envoi, l'application ramène WhatsApp devant, relit le nom de la discussion et continue. Si elle n'y arrive pas, elle s'arrête et dit exactement ce qu'il reste à faire (par exemple « Le texte est parti ; les fichiers attendent dans WhatsApp : appuyez sur Entrée »).

Dans les deux cas :

- **Renvoyer plus tard** : fenêtre du prospect (bouton rose **Options**) → tuile **Infos du RDV**.
- L'historique note le message qui est parti, par exemple « Message « Confirmation du RDV » envoyé dans WhatsApp par l'application (texte + 3 fichier(s)) ». Cela veut dire **envoyé par l'application**, pas « reçu » ni « lu ». La mention « à vérifier » apparaît quand l'application n'a pas vu l'envoi à l'écran : regardez la discussion.
- Le **message vocal** est un fichier audio enregistré une fois (`localisation-3-vocal.mp3`, ou m4a, ogg, opus, wav, aac). WhatsApp l'envoie comme un fichier audio à écouter, pas comme une note vocale enregistrée à l'instant.
- Aucun fichier `localisation…` dans le dossier : seul le texte part.
- Pour ne rien envoyer cette fois : choisissez **Ne rien envoyer** dans la liste avant de fixer le RDV.
- Rien d'autre n'est envoyé automatiquement, et jamais à un prospect marqué « Ne plus contacter ».

Dans le CRM ouvert dans un navigateur (sans l'application), rien ne part seul : la liste choisit le message, et après le RDV la petite fenêtre propose le bouton qui ouvre WhatsApp avec ce texte.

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

**La liste des prospects prend l'écran.** Pendant le travail, la barre de l'application est cachée. Il reste, dans la barre du Sales Desk : le **classement** du jour, et le petit bouton **☰** tout à droite qui ouvre le reste (Capture WhatsApp, Importer une liste, Comptes, Réglages, Se déconnecter, l'état de l'écoute et du CRM). Une pastille de couleur n'apparaît à côté du classement que si quelque chose ne va pas : écoute arrêtée ou en pause, CRM injoignable. Les cartes des listes tiennent sur **une seule ligne**.

Dans le menu ☰ :
- **WhatsApp : à l'écoute · n message(s) entendu(s)** (vert) : la capture automatique fonctionne. Un clic ouvre **Écoute WhatsApp** : chaque message entendu depuis le démarrage (heure, de qui, message, code pub, résultat), le formulaire pour ajouter un contact enregistré avec son numéro, la liste de réglages et le bouton **Mettre l'écoute en pause** (déconseillé). En rouge : voir section 8.
- **CRM synchronisé il y a … min** : la dernière copie envoyée au CRM (automatique toutes les 10 minutes ; les chiffres, toutes les 5 minutes). Un clic montre ce qui part, avec **Synchroniser maintenant**.
- **Classement : 2e sur 3 · 83 %** : votre place du jour pour les nouveaux prospects appelés tout de suite (section 4, « Appeler maintenant »). Un clic montre le classement de toutes les agentes.
- **📷 Capture WhatsApp** : lit la liste des discussions de WhatsApp en un clic, pour rattraper les messages manqués.
- **Importer une liste** : ajoute vos anciennes listes WhatsApp Business (étiquettes « RDV » et « Paid »), voir plus bas.
- **⚙** : réglages (dossier des médias du centre, rappels Windows ; sauvegarde et clé pour l'administrateur).
- **👥 Comptes** (administrateur seulement) et **Se déconnecter**.

**Arabe** : le bouton **عربي** en haut de l'écran (et sur la page de connexion) passe toute l'application en arabe ; **Français** revient en arrière. Le choix est gardé pour votre compte sur ce PC. Les messages envoyés aux prospects, les noms et les notes ne sont pas traduits.

**⚠ appelé il y a … : résultat à noter** sous un statut : un appel a été lancé et son résultat n'est pas noté. Cliquez sur le statut pour le noter.

**Ordre de la liste** : la dernière personne avec qui il s'est passé quelque chose est en haut, comme dans WhatsApp (message, appel, conversation ouverte, statut changé). Un rond rouge donne le nombre de messages non lus ; la liste **Messages non lus** les réunit.

**Conversation WhatsApp** (dans la fenêtre du statut) : ouvre la conversation du prospect dans WhatsApp sur le PC. La fenêtre du statut reste ouverte.

**Couleurs** : à côté de la cloche, choisissez **Rose** ou **CMCG** (les couleurs du logo). Le choix reste sur ce PC.

**Aujourd'hui** s'ouvre sur les **Résultats du jour** (nouveaux messages, ont réécrit, contactés, RDV pris, visites, inscriptions), puis les **Prospects du jour**, à traiter en premier, avec un onglet par situation (À contacter, À rappeler, Intéressés, En attente, Sans réponse / BV…). **Tous les prospects →** ouvre le tableau complet.

Au-dessus du tableau : les cartes de couleur (vos listes ; chaque statut a la sienne, et **Qualifiés** réunit toutes les personnes qui ont répondu et ne sont pas classées « non qualifié »), une ligne fine avec les RDV passés dont la présence n'est pas notée, vos propres statuts et vos anciennes listes, le bouton **Mode focus** (activé d'office : il masque les prospects non qualifiés) et la flamme 🔥 sur les nouveaux prospects pas encore appelés. La pastille verte **Intro envoyée** marque les prospects à qui vous avez déjà envoyé votre présentation sur WhatsApp (ne leur écrivez pas une deuxième fois). Après un clic sur 💬 WhatsApp, la fenêtre du statut vous attend à votre retour dans l'application.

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

### Un prospect sans numéro (nom WhatsApp)

Certaines personnes écrivent sur WhatsApp sous un **nom**, sans montrer leur numéro. L'application les ajoute quand même à votre liste :

- Dans la colonne **Téléphone**, leur nom s'affiche en vert (« @ Meryem K ») à la place du numéro. À droite de la ligne, le bouton **N° à demander** remplace les boutons d'appel.
- **Répondez-lui dans WhatsApp sur le téléphone** et demandez son numéro. L'application ne peut ni l'appeler ni lui écrire tant qu'elle n'a pas de numéro : WhatsApp ne permet pas d'ouvrir une discussion à partir d'un nom.
- Dès que vous avez le numéro, **tapez-le dans la colonne Téléphone** de sa ligne. Les boutons d'appel reviennent.
- Si ce numéro est déjà celui d'un de vos prospects, c'est la même personne : l'application **réunit les deux fiches** et vous le dit.
- Pas de fenêtre « Appeler maintenant » pour ces prospects : il n'y a rien à composer.
- Pour en ajouter un à la main : tapez son nom WhatsApp dans la case téléphone de la première ligne.

### Deux numéros pour un prospect (un pour WhatsApp, un pour les appels)

1. Passez la souris sur son téléphone : un petit bouton rond **+** apparaît dans la case. Cliquez dessus (ou, dans la fenêtre du prospect, **+ 2ᵉ numéro**).
2. Tapez le deuxième numéro sur la ligne **N° 2**.
3. Sur chaque ligne, deux boutons : **WhatsApp** et **Appel normal**. Cliquez sur celui qui correspond : par exemple **WhatsApp** sur le n° 2 et **Appel normal** sur le n° 1. La phrase en dessous résume ce que fera l'application.
4. **Enregistrer**. La case téléphone affiche un petit **2** vert.

Ensuite, tout suit : l'appel WhatsApp, la discussion, les messages, la localisation et le vocal partent vers le numéro WhatsApp ; l'appel normal compose l'autre. Si vous n'attribuez rien, le premier numéro sert à tout.

### Importer ses anciennes listes WhatsApp (étiquettes « RDV » et « Paid », et toutes les anciennes discussions)

**Toutes vos anciennes discussions** : dans **Importer une liste**, choisissez **Anciennes discussions**. Dans WhatsApp, affichez la liste de toutes vos discussions (sans filtre) ; la suite est la même que ci-dessous (lire l'écran, faire défiler, lire la suite). Ces personnes vont dans la carte **Anciennes discussions** : ni « Nouveau » ni flamme. **Seul un message reçu pendant que l'application écoute crée un nouveau prospect** : si une de ces personnes vous réécrit, elle devient « Nouveau » à ce moment-là, avec la flamme et la fenêtre « Appeler maintenant ». L'application importe la liste des personnes (nom ou numéro, date du dernier message), pas le contenu des conversations.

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

**Toutes les 2 minutes, le classement « Appeler maintenant »** : pour chaque agente du PC, ses réponses du jour à la fenêtre du nouveau prospect (appelé tout de suite, dans 5 min, fermé, sans réponse) et sa série. Des nombres seulement, rien des prospects. Le CRM renvoie ceux des autres agentes pour le classement. Tant que le CRM n'a pas été mis à jour, le classement ne montre que les comptes de ce PC, et le dit.

Jamais : les mots de passe, les captures d'écran, les fichiers du centre, le texte des messages envoyés par l'application, les mots des messages non lus (leur nombre et l'heure partent), ni rien de la liste des discussions de WhatsApp en dehors de vos prospects. Les anciennes listes WhatsApp importées ne comptent pas comme nouveaux contacts.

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
| Le téléphone sonne, **pas de fenêtre** sur le PC | Vérifiez que le téléphone est branché et que les appels par le téléphone sont activés (⚙), et que la fenêtre des appels entrants est sur *On*. La fenêtre arrive 2 à 4 secondes après la première sonnerie. |
| « **Le téléphone n'a pas obéi : répondez sur le téléphone** » | Le PC n'a pas réussi à décrocher (ou refuser) : faites-le sur le téléphone. La suite est la même : la fenêtre du résultat s'ouvre si l'appel est pris. |
| Dans la colonne Téléphone, un **nom en vert** à la place du numéro | Cette personne a écrit sans montrer son numéro. Demandez-le-lui dans WhatsApp sur le téléphone, puis tapez-le dans cette case. |
| « **Pas encore de numéro** » quand vous cliquez sur appeler ou envoyer | Même cas : tapez d'abord son numéro dans la colonne Téléphone. |
| L'appel part vers le **mauvais numéro** d'un prospect qui en a deux | Ouvrez le petit **2** dans sa case téléphone et cliquez sur **WhatsApp** / **Appel normal** sur la bonne ligne. |
| Le bouton du RDV affiche **Choisissez la formation** | Cliquez sur la formation en haut de la fenêtre du RDV. |
| Je ne trouve plus **Capture WhatsApp**, **Importer une liste**, **Réglages** | Ils sont dans le bouton **☰**, tout à droite de la barre. |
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
| La fenêtre « Appeler maintenant » **n'apparaît pas** | Elle ne vient que pour un prospect jamais contacté, entendu par l'écoute WhatsApp (pastille verte), et quand vous êtes libre : fermez la fenêtre ouverte dans l'application, raccrochez l'appel en cours. Vérifiez ⚙ → *New lead: "call now" window* : **On**. Essai sans appel : *Show the window (test: no call)*. |
| La fenêtre « C'est l'heure de rappeler » **n'apparaît pas** | Elle vient à l'heure du rappel, quand vous êtes libre, et pas pour un rappel en retard de plus de 2 heures. Vérifiez ⚙ → *Callback: "time to call back" window* : **On**. Essai sans appel : *Show the window (test: no call)*. |
| J'ai écrit à un prospect dans WhatsApp, il **ne remonte pas** dans la liste | ⚙ → *WhatsApp: last conversations on top* dit ce que l'application voit. Il faut **On**, et WhatsApp ouvert sur le PC (réduit ou non) et connecté au compte. Comptez quelques secondes. Un contact **enregistré dans le téléphone** sous un autre nom, ou sous un prénom seul, n'est pas reconnu du premier coup (ce pourrait être quelqu'un d'autre) : ouvrez-le une fois avec le bouton **Conversation WhatsApp** de la fenêtre du statut, restez dessus quelques secondes, l'application retient son nom (il faut le faire deux fois si le nom du contact n'a rien en commun avec celui du prospect). |
| **Conversation WhatsApp** n'ouvre rien | WhatsApp pour Windows n'est pas installé ou n'est pas connecté sur ce PC : ouvrez-le une fois, puis recliquez. |
| La petite fenêtre « vous a réécrit » **n'apparaît pas** | Elle ne vient que pour un prospect qui revient après un jour ou plus, et quand vous êtes libre. Vérifiez ⚙ → *Messages: "wrote again" window* : **On**, et les notifications de WhatsApp (section 3). |
| **« Un texte est déjà écrit dans cette discussion sur le téléphone »** | Un brouillon attend dans WhatsApp sur le téléphone : envoyez-le ou effacez-le, puis recliquez. Rien n'était parti. |
| **« WhatsApp est revenu à la discussion sans que le fichier y apparaisse »** | Regardez la discussion sur le téléphone. Si le fichier manque, envoyez-le depuis le téléphone, ou recliquez. |
| Un message part encore **par WhatsApp sur le PC** alors que le téléphone est branché | ⚙ → *Calls through the phone* doit être **On**, et sous *Messages* : *Sent by the phone*. Sinon cliquez *Send through the phone*. |
| La fenêtre apparaît **sans son** | ⚙ → *Sound of a new lead* : le son n'est pas coupé (*No sound*) et le fichier choisi existe encore. Vérifiez aussi le volume du PC. |
| Le classement ne montre **que les comptes de ce PC** | Le CRM n'a pas encore la version qui reçoit le classement, ou le PC n'a pas Internet. Le classement entre PC reprend seul dès que le CRM répond. |
| « La vidéo de localisation n'est reliée à aucun fichier sur ce PC » | ⚙ → **Location video** → *Choose video…*, puis renvoyez le message. Rien n'était parti. |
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
