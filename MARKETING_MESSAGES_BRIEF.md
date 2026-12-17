# CMCG sales app: how it works, and what message templates it needs

This brief is for whoever writes the WhatsApp message flows and templates for CMCG (Centre Mondial de Comptabilité et de Gestion, a training centre in Tangier, Morocco). It describes the sales app as it is built today: the stages a prospect goes through, when the app proposes or sends a message, the exact placeholder names it replaces, and the limits a template must respect.

Everything below is what the software does now. Where something does not exist yet, it says so.

---

## 1. The setting in one page

- **Who uses it.** Sales agents at the centre, each with a laptop (the "CMCG Agent" app), a work phone with WhatsApp Business plugged into the laptop by USB cable, and a headset. A web CRM holds the same data for the managers.
- **Where prospects come from.** Mostly Meta ads that open a WhatsApp chat with an agent. The ad's welcome message carries `Ref: <code>`, which tells the app which ad the prospect came from. Others call the phone, walk in, or are recommended.
- **What the agent does.** Calls the prospect (WhatsApp call or normal call), notes the result with one click, books an appointment (RDV) at the centre, and follows up until the prospect visits and registers.
- **The goal of every message.** Get the prospect to come to the centre: RDV booked → prospect shows up → registration. Registration and payment happen at the centre, not in WhatsApp.
- **Courses sold.** Compta, Compta complète, RH, RH Executive, Cours de soutien. Each prospect has one course of interest (`{formation}`).
- **Centre hours for RDV.** 11:00 to 19:30 (last slot), 30-minute slots.
- **Language.** The agents' screens and the current templates are in French. Prospects are Moroccan; many write in Darija or French. Templates may be written in either, but each template is one fixed text: the app does not pick a language per prospect.

---

## 2. How messages leave: three kinds

| Kind | Who triggers it | Sent how |
|---|---|---|
| **Suggested message** | The app shows one green button with the message that fits the prospect's situation right now. The agent clicks it. | Phone plugged in: the phone sends it at the click. No phone: WhatsApp opens on the PC with the text written, and the agent presses Send. |
| **RDV message** | The agent books or moves an RDV. The message chosen in the booking window leaves right after, without another click. | Same channel as above. This is the **only message that leaves by itself**. |
| **Quick message** | The agent opens her list of messages on a prospect's row and clicks one. | Same channel. One click = one send to one prospect. |

Rules that shape every flow:

1. **Nothing is scheduled or sent in bulk.** There are no timed sequences, no broadcasts, no chatbot, no automatic replies. A "flow" is a set of templates the app proposes at the right moment; an agent's click sends each one. Bulk sending is deliberately not built (WhatsApp ban risk).
2. **One suggestion per moment.** Once a suggested message has been used for a situation, it is not proposed again for that same moment (details in section 4).
3. **Never to a prospect marked "Ne plus contacter"**, and never to a closed prospect (registered, not interested, other city, not qualified, wrong number).
4. **Messages are plain WhatsApp text** from the agent's own number: no buttons, no lists, no forms. Line breaks, emoji and links work. Files can be attached (section 6).
5. **The agent can edit the text before it leaves** for the RDV message, and can always choose a different message from the list.

---

## 3. The prospect's stages

### 3.1 Status (one per prospect)

| Status key | Label on screen | Meaning |
|---|---|---|
| `new` | Nouveau | Just arrived, nobody has contacted them yet |
| `no_answer` | Sans réponse | Called, no answer or voicemail; also "intro sent on WhatsApp, waiting for the answer" |
| `callback` | À rappeler | The agent (or a missed incoming call) set a time to call back |
| `contacted` | En discussion | Reached and talking; no RDV yet |
| `booked` | RDV | An RDV at the centre is booked |
| `visited` | Venu, pas inscrit | Came to the centre, did not register |
| `registered` | Inscrit | Declared registered (closed, won) |
| `not_interested` | Pas intéressé | Closed |
| `other_city` | Autre ville | Not in Tangier: out of zone (closed) |
| `not_qualified` | Non qualifié | Clicked the ad by mistake, level of studies too low, or another reason (closed) |
| `wrong_number` | Numéro incorrect | Closed |

### 3.2 Results the agent clicks after a call

| Button | What it does |
|---|---|
| **RDV** | Opens the booking window: course, day, hour, and the message to send |
| **BV** (voicemail), **Sans réponse**, **Occupé** | Status `no_answer`, one more call attempt counted |
| **À rappeler** | Callback at a chosen time (in 30 min, 1 h, 2 h, this afternoon, tomorrow, a date) |
| **Intéressé** | Status `contacted` |
| **Localisation** | "I sent the location, they will say when they come": stays `contacted`, follow-up set 2 days later |
| **Va réfléchir** | "They want to think": stays `contacted`, follow-up set 2 days later |
| **Intro WhatsApp** | "I sent my introduction (text or voice), waiting for the answer": waits 24 h, then comes back as a follow-up |
| **Pas intéressé / Autre ville / Clic par erreur / Pas le niveau** | Closes the prospect |
| Agents' own statuses | Each agent can add her own labels with a follow-up delay (none, 1, 2, 3 days, 1 week, 2 weeks, …) |

### 3.3 RDV states

| Key | Label | Meaning |
|---|---|---|
| `fixe` | RDV fixé | Booked |
| `a_confirmer` | À confirmer | The day before, the agent must confirm it with the prospect |
| `confirme` | Confirmé | The prospect confirmed they will come |
| `reporte` | Reporté | Moved to another date |
| `annule` | Annulé | Cancelled |
| `non_presente` | Non présenté | No-show: the prospect did not come |
| `visite` | Visite effectuée | The prospect came |

The day before an RDV, the app gives the agent a task "Confirmer le RDV".

### 3.4 Things that happen without the agent

- **A new WhatsApp message from an unknown number** creates a prospect (`new`) and shows the agent a big "call now" window.
- **A known prospect writes again** after a quiet period: they are put back in today's work list.
- **A callback's time arrives**: a big "time to call back" window.
- **The phone rings** (incoming call): a window shows who it is. Missed or refused calls put the prospect in "À rappeler".

None of these sends a message. They only bring the prospect in front of the agent.

---

## 4. The six situations the app suggests a message for

A centre template has a field **"suggéré quand"** (suggested when). It takes one of these keys. The app picks the template whose key matches the prospect's situation.

| Key | Name on screen | Exactly when it is proposed | When it stops being proposed |
|---|---|---|---|
| `new` | Nouveau prospect (premier message) | Status `new` and no message sent yet | After any message is sent |
| `no_answer` | Après un appel sans réponse | Status `no_answer`, after a call with no answer | Once sent after that call; proposed again after the next unanswered call. Not proposed while an "Intro WhatsApp" is awaiting its answer |
| `rdv` | RDV fixé (confirmation) | An RDV has just been booked or moved, and no RDV message was sent since | Once an RDV message is sent for that booking |
| `rdv_soon` | RDV aujourd'hui ou demain (rappel) | The RDV is today or tomorrow, and no RDV message went out in the last 16 hours | For 16 hours after each RDV message |
| `no_show` | RDV manqué | The prospect has a missed RDV | For 20 hours after it is sent |
| `follow_up` | Relance (en discussion, visité) | Status `contacted`, `callback` or `visited`, and nothing sent in the last 48 hours | For 48 hours after any message |
| *(empty)* | Jamais suggéré (menu seulement) | Never proposed; available in the list "Autres messages" | — |

Priority when several apply: an upcoming RDV first (`rdv`, then `rdv_soon`), then `no_show`, then the status-based ones.

**Only one template per key is used for the suggestion** (the first in the list with that key). Extra templates for the same stage (for example a second, stronger follow-up, or an offer) must be "menu only" templates or agents' quick messages (section 7), chosen by hand.

### Stages that have no suggestion slot today

These exist as stages in the app but have no automatic suggestion. A template for them can still be written; the agent picks it from the list:

- RDV confirmed by the prospect (thank-you / what to bring)
- RDV moved or cancelled
- Second and third follow-up after silence (only one `follow_up` template is proposed, every 48 h)
- Came to the centre but did not register (`visited` uses the same `follow_up` slot as "in discussion")
- A special offer or deadline
- After registration (welcome, start date)
- "Thinking about it" and "location sent" (both fall under `follow_up` after 2 days)
- Reply to a prospect who is out of zone or below the required level

If separate automatic slots are wanted for any of these, that is a change to the software, not just a new template.

---

## 5. Placeholders (the app calls them "composants")

Written in curly braces, lowercase, exactly as below. The app replaces them when the message is prepared.

### Text placeholders

| Placeholder | Replaced by | Example |
|---|---|---|
| `{prenom}` | The prospect's first name (first word of the name) | Salma |
| `{nom}` | The prospect's full name | Salma Bennani |
| `{formation}` | The course they are interested in | Compta complète |
| `{rdv}` | Day and hour of the RDV, with "aujourd'hui," or "demain," in front when it applies | demain, samedi 12 décembre à 15h00 |
| `{date}` | The day of the RDV | samedi 12 décembre |
| `{heure}` | The hour of the RDV | 15h00 |
| `{centre}` | The centre's name | CMCG |
| `{adresse}` | The centre's address | (set by the admin) |
| `{maps}` | Google Maps link to the centre | (set by the admin) |
| `{video}` | Link to the video that shows how to find the centre | (set by the admin) |
| `{agent}` | The agent's first name | Souad |

### Attachment placeholders (they send a thing, they write nothing in the text)

| Placeholder | What it sends | Where it works |
|---|---|---|
| `{position}` | The phone's current GPS location, as a WhatsApp location | Agents' quick messages, phone plugged in |
| `{video_localisation}` | The location video file stored on the agent's laptop | Agents' quick messages |

### Behaviour to write around

- **A line with an empty RDV, address or link is removed entirely.** If `{rdv}`, `{date}`, `{heure}`, `{adresse}`, `{maps}` or `{video}` has no value, the whole line that contains it is dropped. So put each of these on its own line, and never put essential text on the same line. Example: `Itinéraire : {maps}` on one line.
- **`{prenom}`, `{nom}`, `{formation}`, `{agent}`, `{centre}` are replaced by nothing when empty**, and the line stays. Many prospects have no name yet (only a number), so a template must still read well without the name: "Bonjour {prenom}," becomes "Bonjour,". Avoid sentences that break without `{formation}`.
- **`{rdv}`, `{date}`, `{heure}` only have a value when an RDV exists.** Do not use them in first-contact or follow-up templates.
- **`{nom}` is the full name**, not the family name.
- Any other word in braces is left as written. There are no placeholders for price, discount, start date, group, city, level of studies or ad code.

---

## 6. Attached files

A centre template can attach up to **5 files** from a folder on each agent's laptop ("CMCG Médias"). A file is named by the start of its file name: writing `localisation` attaches every file whose name starts with "localisation" (for example `localisation-1-photo.jpg`, `localisation-2-video.mp4`, `localisation-3-vocal.mp3`), in name order.

- Files can be images, videos, PDFs or audio. An audio file arrives as an audio file to play, not as a freshly recorded voice note.
- The text is sent first, then the files.
- If a template needs a brochure, a price list or a programme PDF, say which file it expects and what its name should start with, so the centre can put it in the folder.

---

## 7. Where templates live, and their limits

| | Centre templates | Agents' quick messages |
|---|---|---|
| Written by | The admin, in the CRM (Réglages → Messages WhatsApp et centre) | Each agent, on her laptop |
| Shared with | All agents | Only that agent |
| How many | **15 at most** | 50 per agent |
| Text length | **1,000 characters at most** | 2,000 characters at most |
| Fields | Name, "suggéré quand" (section 4), attached files, text | Name, text, attached files, `{position}`, `{video_localisation}` |
| Can be suggested automatically | Yes, by its "suggéré quand" key | No, always chosen by hand |
| Placeholders | All text placeholders | All text placeholders + the two attachment ones |

### The RDV message, per course

In the booking window the agent chooses the course first; the app then proposes the message in this order:

1. The message the agent last sent for that course on that laptop.
2. A message whose **name contains the course's name** as whole words (for example "RDV RH", "RDV Compta complète"), an agent's own message before a centre one. This is how a course gets its own RDV message.
3. The centre template with the key `rdv` ("Confirmation du RDV").

The agent can also pick "Ne rien envoyer" (send nothing).

So a set of RDV confirmations, one per course, should be delivered as messages named `RDV <course name>` with the exact course names: Compta, Compta complète, RH, RH Executive, Cours de soutien. The longer name wins: "RDV Compta complète" is used for Compta complète only, and "RDV Compta" for Compta only.

---

## 8. The templates in the app today

These are the defaults. They can all be replaced.

| Name | Key | Attached | Text |
|---|---|---|---|
| Premier message | `new` | — | Bonjour {prenom}, merci pour votre message !<br>Je suis {agent}, du {centre}.<br>Quelle formation vous intéresse, et quel est votre niveau d'études ? Je peux aussi vous appeler : à quelle heure êtes-vous disponible ? |
| Appel sans réponse | `no_answer` | — | Bonjour {prenom}, c'est {agent} du {centre}.<br>Je viens d'essayer de vous appeler au sujet de la formation {formation}.<br>À quelle heure puis-je vous rappeler ? |
| Confirmation du RDV | `rdv` | localisation | Bonjour {prenom}, votre rendez-vous au {centre} est bien noté : {rdv}.<br>Adresse : {adresse}<br>Itinéraire : {maps}<br>Vidéo pour trouver le centre : {video}<br>À bientôt ! {agent} |
| Rappel du RDV | `rdv_soon` | localisation | Bonjour {prenom}, petit rappel : nous vous attendons {rdv} au {centre}.<br>Merci d'arriver 10 minutes avant {heure}.<br>Itinéraire : {maps}<br>Pouvez-vous me confirmer votre présence ? |
| RDV manqué | `no_show` | — | Bonjour {prenom}, nous vous attendions au {centre}.<br>Pas de souci : quel jour pouvez-vous passer ? Je vous réserve un nouveau créneau. |
| Relance | `follow_up` | — | Bonjour {prenom}, c'est {agent} du {centre}.<br>Avez-vous pu réfléchir à la formation {formation} ? Je reste disponible pour toutes vos questions. |
| Localisation du centre | *(menu only)* | localisation | Voici l'adresse du {centre} : {adresse}<br>Itinéraire Google Maps : {maps}<br>Vidéo pour trouver le centre : {video} |

---

## 9. What to deliver

For each template, give:

1. **Name** (60 characters at most; for a per-course RDV message, `RDV <course name>`).
2. **Where it goes**: centre template or quick message.
3. **"Suggéré quand" key** from section 4, or "menu only". Remember only one centre template per key is proposed automatically.
4. **Text**, using only the placeholders of section 5, within the length limit, with each RDV / address / link placeholder on its own line.
5. **Attached files**, as starts of file names, if any.
6. **When the agent should use it**, in one sentence, for the ones that are chosen by hand.

A useful set covers at least:

- First message to a new prospect (`new`)
- After an unanswered call (`no_answer`)
- RDV confirmation: one general (`rdv`), and one per course as quick messages
- RDV reminder the day before / the same day (`rdv_soon`)
- No-show (`no_show`)
- Follow-up after silence (`follow_up`)
- By hand: location, what to bring to the RDV, RDV moved, came but did not register, offer or deadline, second and last follow-up, welcome after registration

Constraints to keep in mind while writing:

- The 15 centre templates are a hard limit; 7 are used today. Anything beyond goes to quick messages.
- A message comes from a real agent's WhatsApp, in a one-to-one chat. It should read like a person wrote it, and a reply goes to that agent.
- Do not promise anything the app cannot fill in: there is no price, discount, start-date or seat-count placeholder. Such facts must be written as fixed text and kept up to date by the centre.
- Prospects who asked not to be contacted never receive anything, so no template is needed to "win them back".
