NSPIRED — Architecture

Document: "docs/architecture.md"
Status: Architectural specification and implementation plan
Repository: this is foundry — the new DIFF. The specification below was written from TRNV's
perspective (the variable-speed disc recorder): TRNV is the application that applies DSP to
"diffops", so §13–§15 rename trnv's own files and stored keys, §16.2–§16.5 describe the disc
and audio instance, and §17 sequences work in that repository. Those sections name another
repository. Here, "diffops" is implemented and exercised on documents.

Implementation status: the core is implemented here, under lib/diffops/, and verified by
foundry/scripts/checkdiffops.mjs. The measured statement below names every module and what it
does. What is not implemented in this repository is §13–§17, which belongs to TRNV.

Paths identified as current refer to the existing repository. Post-rename paths identify intended targets, not existing files.

Implementation status in THIS repository (measured, not planned):

WEAVE, RIPPLE and DIFF now exist here, under lib/diffops/:

- weave.js — the snapshot. Claims are (source, span, content digest); no characters are read.
- ripple.js — recursive differential analysis over the snapshot tree, closed vocabulary.
- dspps.js — reproduction and irredundance: the proof step (replay, reproduces, irredundance, measured). There is no separate replay module.
- diffops.js — the door that composes them, and the domain seam.
- names.js — the ten names, spelled once.
- canon.js — serialize, digest, fingerprint.

Verified by foundry/scripts/checkdiffops.mjs (run `npm run test:diffops`), including replay
digest equality and one-step-removal irredundance. /api/diff carries the result beside the flat
survey.diff/2 fields, so existing callers are unaffected.

What this means for the disc: the core reads spans and digests, not text. Connecting audio needs
a reader that emits one claim per take or region with frame offsets and a PCM digest, and nothing
in the modules above changes. §13–§17 of this document describe a different repository and are
not implemented here.

---

1. Purpose

NSPIRED reconstructs, examines, compares, generates, and navigates states.

Its central capability is reproducible state reconstruction and verified state transition across heterogeneous source material. It is not document comparison, version control, audio processing, or AI-assisted analysis considered separately.

Source material may include documents, text, code, structured data, audio, and other material for which a reconstruction contract can be defined.

The reconstruction is domain-specific. The principles governing state identity and transitions are not restricted to one input domain.

The foundational requirement is exact reconstruction by logic alone, without AI or token counting. A document that can be reconstructed exactly provides a reproducible baseline. The difference between two such states can then be represented as operations rather than inferred as a guess.

Differential operations extend beyond equality. They describe changes that preserve the identity of the thing being transformed, including changes that can be recreated while still producing a matching hash.

The variable-speed disc recorder in this repository is the first domain in which the contract is intended to operate end to end. It is an implementation example, not the architectural boundary.

2. State model

2.1 State and snapshot

A state is an identifiable, reproducible representation of source material at a point in its evolution.

A snapshot is an identifiable state, not a description of a state. A description can be argued with; a snapshot can be replayed.

A state may be:

- Historical: previously existing and recorded.
- Present: current relative to an observer's reference point.
- Future: a specified or generated target that has not yet existed.
- Lateral: an alternative state that is neither necessarily earlier nor later than another state.

These categories describe relationships to an observer or reference point. They do not independently establish authority, validity, or desirability.

2.2 Reference point and time

Past, present, and future are relative to the observer's reference point. They are not inherent properties that determine the authority or validity of a state.

A state is logged when a snapshot of it is written to the log.

From the present, the past is logged. Looked at from the past, the present was an event that had not yet been logged. The pair reads forward or backward depending on the endpoint from which it is observed. Replay is symmetric.

The time question is therefore not merely a question about sequence.

2.3 Transitions

A transition is expressed as:

origin → operation(s) → destination

There may be multiple valid minimal paths between two states. A unique path is not assumed.

The contract addresses four questions:

- Forward: What operation takes T₀ to T₁?
- Backward: What reverses that operation?
- Lateral: What distinguishes two independently valid states?
- Residual: What remains unexplained after reconstruction?

Equality is not the central question. Null says nothing happened; equal says nothing is distinguishable. Both treat the two states as fixed.

The relevant question is what operation exists between the states and what that operation is permitted to do while preserving the identity of the thing being transformed.

2.4 Desirability and authority

Reaching a target proves that a transition achieved the represented destination. It does not establish that the destination was desirable, safe, or justified.

Those judgments belong to the operator, "justice".

3. Architectural boundary and authority

This architecture is governed by the following requirements:

- Recognise the architecture; do not replace it with an agent's interpretation of what it should be.
- Before proposing changes, establish what already exists, what is operational, what is exposed through APIs, what service bindings exist, what has been independently verified, and what remains conceptual or planned.
- Do not recreate existing capabilities under new names.
- Do not collapse separate components merely because their responsibilities appear related.
- Do not assume a proposed integration is already implemented.
- Do not make design decisions on behalf of the operator.
- Do not confuse successful reconstruction with proof of desirability or correctness.
- Preserve the distinction between a measured difference and its semantic significance.

This specification describes architecture and a proposed implementation plan. It does not itself authorize implementation.

The repository-specific changes are identified in §§13–17. Their sequence is intended to keep each change independently inspectable and verifiable.

The operator retains authority over design decisions, acceptance, and the designation of master truths.

4. Architecture and component responsibilities

The architecture is described below in the order the components are applied, beginning with snapshot reconstruction.

Functions and contracts are identified within the components they connect. They are not independent architectural layers merely because they have names.

4.1 DIFF

DIFF is the differential layer. It contains and operates on WEAVE and RIPPLE.

Its responsibility is the derivation of minimal transitions between states and their reverse paths.

- WEAVE creates the logical snapshot.
- RIPPLE recursively analyzes snapshots and derives the operations between them.
- Together, WEAVE and RIPPLE provide "diffops", the differential-operations capability.

DIFF does not decide whether a destination was worth reaching.

WEAVE

WEAVE reconstructs source material into a logical snapshot without AI.

Its reconstruction process consists of a parse, followed by a grammar parse and tree walk.

WEAVE establishes the reproducible baseline. Its output is T₀, which RIPPLE reads.

WEAVE is the snapshot creator. No other component takes the snapshot in this architecture.

RIPPLE

RIPPLE performs recursive differential analysis on snapshots.

It receives WEAVE's T₀ and a later T₁, examines what changed recursively, and derives the operations between them.

RIPPLE does not create snapshots. WEAVE does.

Without RIPPLE, there are two states but no derived account of the operations connecting them.

RIPPLE derives transitions. It does not replace WEAVE.

"diffops"

"diffops" means DIFFERENTIAL OPERATIONS.

It is the combined capability of WEAVE and RIPPLE and the module that holds them. The name retains its vowels because it is an established term of art.

"dsp" and "dspps"

"dsp" means digital signal processing.

The differential transitions can be measured through domain-specific instruments. In the audio instance, DSP is applied to differential operations.

"dspps" means "dsp" applied to ops. It defines the measurement contract: the null test, residual, and threshold used to establish whether a returned representation matches its origin.

The residual is evidence of the measured relationship. It is not a semantic verdict.

4.2 NEXUS

NEXUS is the adapter between components and the operator. It is also an application in its own right.

NEXUS holds TRNV and CODS.

It translates card contents and routes operator actions. It does not perform the reasoning assigned to JUSTICE.

TRNV

TRNV is the operator-facing interaction application. It applies DSP to differential analysis.

It is the deck, disc, wheel, and print: an instrument through which the operator can hear, see, navigate, and inspect differential results.

Its parts include:

- "varidsc" — transport.
- "varispd" — speed.
- "trnvd" — where take audio lives.
- "trnvth" — turn authentication.

TRNV displays and supports inspection. It does not issue a verdict.

CODS

CODS is the card system.

Cards carry the evidence and inspection record:

- What was inspected.
- Which source was inspected.
- What held.
- What changed.
- What was unresolved.
- What was blocked.
- What was not attempted.
- What requires operator attention.

CODS is the surface read by "justice". NEXUS translates card contents and routes operator actions.

CODS remains the card system inside NEXUS. The historical name change does not eliminate the cards.

4.3 TRUTH

TRUTH is the ledger of provenance and authority.

It holds "mastertrths": the truths that "justice" designates as master. The singular form is "mastertrth".

"truthps" identifies operations on the ledger, including reading and writing records so that what is held can be checked rather than merely asserted.

TRUTH is not an all-knowing authority. The operator determines which truths are master.

4.4 PULSE

PULSE is the ambient assistant.

Its contextual analysis runs through JUSTICE. PULSE and JUSTICE learn from each other.

PULSE communicates with the operator through haptic and non-verbal signals. A signal does not itself require words or reasoning.

PULSE notices and surfaces activity. It does not independently decide what the operator should accept.

4.5 JUSTICE

JUSTICE provides contextual reasoning.

Its responsibilities include:

- Intent.
- Domain.
- Evidence.
- Confidence.
- Decision history.
- Learning from correction.

JUSTICE places its conclusions on CODS through NEXUS. "justice", the operator, determines what is accepted.

A conclusion is not true merely because JUSTICE produced it.

4.6 TEW

TEW is the workflow environment in which the rest of the system operates.

4.7 "justice"

"justice", lowercase, is the operator.

It is not JUSTICE written in lowercase.

The operator decides which truths are master and what is accepted.

4.8 Responsibility boundaries

The following distinctions are architectural constraints:

- WEAVE takes snapshots; RIPPLE does not.
- RIPPLE derives differential operations; WEAVE does not perform RIPPLE's recursive analysis.
- DIFF contains WEAVE and RIPPLE.
- "diffops" is the combined differential-operations capability.
- TRNV displays and supports proof and inspection.
- NEXUS translates and routes.
- CODS carries evidence.
- JUSTICE reasons.
- PULSE notices and signals.
- TRUTH records provenance and authority.
- "justice" decides.

No component acquires authority merely by producing a result.

5. Naming convention

5.1 General construction rule

The composite naming convention is:

Two ideas, one word, lowercase, attached.

The first idea keeps all of its vowels. The second idea loses its vowels.

A first idea can be replaced by a number where one fits.

Examples:

First idea| Second idea| Result
"reconsidered"| "retained"| "reconsideredrtnd"
"stale"| "carryover"| "stalecrrvr"
"master"| "truths"| "mastertrths"
"carried"| "forward"| "carriedfrwrd"
"justified"| "innovation"| "justifiednnvtn"
"justified"| "drop"| "justifieddrp"
"spurious"| "innovation"| "spuriousnnvtn"
"silent"| "drift"| "silentdrft"
"justified"| "fraction"| "justifiedfrctn"
"monotone"| "evidence"| "monotonevdnc"

The "stalecrrvr" construction explicitly treats "y" in "carry" as a vowel. For this rule, vowels include a, e, i, o, u, and the identified "y" in that syllable.

5.2 Case

Case does not ordinarily change the identity of a name.

For example:

- "trnv" and TRNV are the same name.
- "diffops" and DIFFOPS are the same name.
- "ripple" and RIPPLE are the same name.

Lowercase is preferred except where a structure is conventionally written in caps.

The operator distinction is not a general case variation:

- "justice" means the operator.
- JUSTICE means the reasoning component.

Those meanings must not be conflated.

5.3 Named exceptions and established forms

The following forms have explicitly identified treatment:

- "diffops" — DIFFERENTIAL OPERATIONS. The combined WEAVE/RIPPLE capability and its module. It retains its vowels as an established term of art.
- JUSTICE, PULSE, TRNV, CODS, NEXUS, DIFF, WEAVE, RIPPLE, TRUTH, TEW — structural names, conventionally written in caps.
- "justice" — the operator, distinguished from JUSTICE.
- "dsp" — an abbreviation retained as given.

These named cases do not erase or replace the general composite naming rule.

"relocated" is an established member of the differential vocabulary in §9. It is retained as specified there; its inclusion in that vocabulary does not, by itself, establish that it is a composite name generated by §5.1.

5.4 Brand and application identity

The brand is "nspired" / NSPIRED.

The application is TRNV.

The brand is not the application. The application is not an architectural layer. TRNV is held within NEXUS.

6. Origin and lineage

6.1 Origin responsibilities

JUSTICE provides reasoning: intent, domain, evidence, confidence, decision history, and learning from correction. The operator is "justice", lowercase. The casing distinguishes the component from the person.

Both JUSTICE and PULSE hold contextual understanding of domains.

PULSE is the ambient assistant. Its contextual analysis runs through JUSTICE, and the two learn from each other. It communicates with the operator through haptic and non-verbal signals.

TRNV applies DSP to differential analysis through "diffops". It is the instrument through which the operator interacts with CODS, including through PULSE.

NEXUS is the adapter between these systems and an application in its own right. It is built as a card adapter on CODS: cards are translated so the operator can act on them.

Domain awareness, contextual awareness, and reasoning are separate responsibilities. NEXUS routes between them.

CODS exposes work as evidence-bearing cards, including what was inspected, what was established, what changed, what remains unresolved, what was blocked, what was not attempted, and what needs operator attention.

6.2 Historical lineage

The following names record lineage. They are historical references, not definitions or permission to collapse current responsibilities:

Historical name| Current name or relationship
GCA| WEAVE
RDA| RIPPLE
ARA| JUSTICE
AA| PULSE
CODS| NEXUS, with CODS cards retained inside it
BLOX| "diff"

The CODS/NEXUS distinction is important: CODS became the adapter name in the lineage, while the cards remain CODS inside NEXUS.

Older names remain recorded as history. They do not replace the current architecture.

7. Component input/output obligations

These obligations describe responsibilities, not necessarily application boundaries.

Component| Input| Output and obligation
DIFF| Two states| Steps between them and the reverse path; each step replayable. It does not judge the destination.
WEAVE| Source material| An immutable snapshot T₀ with sources and claims; same input produces the same bytes and digest.
RIPPLE| T₀ and a later T₁| Derived minimal steps from the closed vocabulary in §9, plus residual. It does not take the snapshot.
"dspps"| Returned copy and WEAVE baseline| Residual. Zero residual and matching digest establish an exact match; otherwise the result is reported as not exact.
NEXUS| Card contents and operator action| Translated card and routed request. It does not reason.
TRNV| Steps, residual, and disc| Audible and visible inspection that the operator can navigate. No verdict.
CODS| Results and their evidence| Cards recording inspection, what held, what changed, unresolved matters, and operator requirements.
TRUTH| Provenance and an authority decision| A record that can be read back and checked; "truthps" are its operations.
PULSE| System activity| A signal the operator can notice. It does not interpret the signal for them.
JUSTICE| Intent, domain, evidence, confidence, and history| A reasoned conclusion on a card, not a truth merely because it is concluded.
TEW| Work| The environment in which it runs.
"justice"| Cards| Determines which truths are master and what is accepted.

A foundational structure may be written in caps or lowercase without changing its identity. The operator is the explicit exception: "justice" is lowercase and is not JUSTICE written small.

8. Measurement contract

8.1 State-to-signal representation

A reproducible representation of a state can be mapped into a signal.

Given S₀, S₁, and a measured residual R, the basic relationship is:

R = S₁ − S₀

A real comparison must account for encoding, alignment, normalisation, sampling, and tolerance.

For document-to-signal comparison, the encoding contract must be stated before the residual can be interpreted. In the specified audio instance, bytes are mapped into samples without resynthesis, so that zero is a value the residual can reach.

The residual is evidence of a difference between measured representations. It is not, by itself, an explanation of semantic significance.

8.2 Measurement instruments

Available DSP instruments include:

- Null testing.
- Residual analysis.
- Spectral analysis.
- Cross-correlation.
- Alignment.
- Windowing.
- Thresholding.
- Reconstruction testing.

These instruments report measurements. They do not judge meaning or desirability.

DSP is one measurement instrument. The architecture permits other domain-specific instruments to measure the same transition principles. No domain is required to use audio encoding, and different domains are not assumed to share identical measurement semantics.

8.3 "dspps"

"dspps" is the measurement contract: "dsp" applied to operations.

A differential operation's residual is its evidence.

A text claim is verified by a quotation resolving to its source. A disc's claim is verified by subtraction under the defined encoding contract.

8.4 Audio instance

The disc is T₀. Takes are keyed by PCM hash plus span in disc seconds. The print is T₁.

WEAVE takes T₀ as a logical snapshot through a parse, followed by a grammar parse and tree walk. No AI is involved in this reconstruction.

The audio instance uses the following provenance and classification terms:

- A live take is "fresh".
- A bounce is "carry".
- A take whose audio cannot resolve is equivalent to a citation that cannot be found: it is counted, not trusted.
- Moving a take is "relocated".
- Importing the same audio twice is "spuriousnnvtn".
- A take that drops out because its audio vanished is "silentdrft".
- Whether a mix is better is "not measured".

The instrument reports difference. The operator decides.

What is measured is the transition. What is heard is the perception of it. What is decided is the operator's.

9. Differential core

9.1 Closed vocabulary

The ten differential names are:

"reconsideredrtnd" · "carriedfrwrd" · "relocated" · "stalecrrvr" · "justifiednnvtn" · "justifieddrp" · "spuriousnnvtn" · "silentdrft" · "justifiedfrctn" · "monotonevdnc"

RIPPLE reads these names. They are spelled once in one module, and WEAVE emits the same spellings.

9.2 Replay-step mapping

Replay uses a smaller vocabulary of steps. The mapping is:

Replay step| Differential counterpart
"add"| "justifiednnvtn" where evidence accounts for it; "spuriousnnvtn" where none does
"drop"| "justifieddrp" where the evidence went; "silentdrft" where the text moved and the evidence did not
"relocate"| "relocated"
"swap"| "stalecrrvr", at claim level
"keep"| Nothing happened; "carriedfrwrd" where it carried

"justifiedfrctn" is the accounted share.

"monotonevdnc" indicates whether evidence only accumulates.

9.3 Identity and provenance

Identity is evidence, not wording.

A claim is keyed by the source it cites and the resolved span of that evidence, not by the text of the claim.

Changed sources are computed. Content hashes determine whether the evidence moved.

A move is "relocated", not a drop plus an invention.

Provenance is recorded, not self-reported:

- "fresh" means derived from the evidence.
- "carry" means the prior snapshot was reused.

Abstention is structural. Without ground truth, the result is "regression: not measured".

RIPPLE operates at container level. A carried claim in a changed container is stale. This coarseness is part of the result, not a defect to be silently smoothed over.

9.4 Step definition and replay

A step is one operation on a snapshot from the closed set above.

It names exactly one claim and nothing else. No step touches two claims. No step depends on anything except the snapshot handed to it.

A step is expressed as:

(snapshot, step) → snapshot

It uses no clock, randomness, ambient state, or network.

Canonical ordering is:

1. Source ID.
2. Span start.
3. Step kind.

The same sequence applied to the same T₀ must produce the same bytes and digest on any machine.

Replay is the proof mechanism: the derived operations must reproduce the destination.

9.5 Minimality

Minimality is narrowly defined.

A sequence is irredundant if removing any one step means replay no longer reproduces T₁.

Each step is the smallest operation for that claim. For example, "relocate" is used where "drop" plus "add" would also have worked.

This is not a claim of global minimality.

9.6 Claims not established

The following claims are not established by the architecture alone:

Claim| Required test or limitation
No shorter sequence exists| Requires searching the whole step space. The space is unbounded, so no test is currently available; record as not established.
Steps commute| Replay every permutation of independent steps and compare digests.
Reproduction generalises| Run the suite for each input class, including text snapshots and audio discs.
Minimality generalises across a corpus| Run size-distribution tests over many T₀/T₁ pairs against a lower bound.
An unlogged state was the right one to log| No test exists before the snapshot is written; record as "regression: not measured".

9.7 Self-contained replay

Between two logged states, no outside system is required by the replay contract.

The states are the evidence. The steps are derived from them. Replay determines whether the destination is reproduced.

Forward and backward use the same machinery with the endpoints exchanged.

10. State generation and lateral alternatives

A state can be taken, kept, and returned to. A snapshot can be written and recreated. This is the foundation, not the full capability.

The broader hypothesis is that states not yet logged can be generated from what is logged and understood in the present.

These may include:

- Future states that have not previously existed.
- Lateral alternatives that branch rather than follow a sequence.

Each generated state can be examined using the same machinery: derive the transition, replay it, and compare digests.

That proves arrival at the represented state. It does not prove that the state was worth generating. Until logged and evaluated, a generated state is a candidate, not a recommendation.

Lateral alternatives are independently valid states. Two participants may hold different states, and the difference between them is information. A branch is not an error to be ranked away. It can be verified on its own terms and compared with another state.

11. Schema development and the survey

11.1 WEAVE's two passes

WEAVE's two passes have different responsibilities.

First pass: establishes what is present, what can be identified, and what can reliably be extracted.

Second pass: grammar parse and tree walk expose relationships, classifications, boundaries, and taxonomy that the first pass cannot establish.

The results inform subsequent extraction. This creates a feedback process:

1. The deterministic pass improves the extraction inputs.
2. Extraction and model outputs expose what the current schema could not represent.
3. The survey makes those gaps visible.
4. The next schema version can be developed using both structural findings and downstream observations.

11.2 Schema versioning

Schema changes are versioned candidates.

Enrichment produces a candidate. An existing assessment retains the schema version under which it was taken.

Comparisons within one schema version compare assessments made with the same instrument. Comparisons across schema versions compare measuring instruments, not merely states.

11.3 Model and deterministic responsibilities

Models may propose schema improvements.

Deterministic validation and explicit versioning govern the acceptance of those proposals. The instrument must not grade itself against an unrecorded moving standard.

11.4 Survey responsibility

The survey is the instrument that exercises schema development.

It allows material to be submitted, the second-pass examination to be configured, and the resulting taxonomy and schema limitations to be inspected.

The survey is not the state engine. It tunes the engine's inputs and exposes what the current schema cannot represent.

Model metrics measure whether improved inputs actually produce better downstream results at lower cost. That outcome remains to be established by measurement.

12. Governing principles

The architecture operates under the following principles:

- Source is truth.
- Which truths are master is the operator's decision; those records are "mastertrths".
- Execution is reality.
- Everything outside source and execution is the experiment.
- Authority is explicit.
- Hierarchy is mutable.
- Unresolved state remains visible.
- Provenance matters.
- Context and reasoning are distinct.
- Ambient presence is not autonomous authority.
- TRNV applies DSP to "diffops" and supports proof of an exact copy through logic.
- JUSTICE reasons.
- NEXUS routes and translates.
- Verification must be demonstrated.
- Platform identity is not an architectural dependency.
- Human judgment remains authoritative.
- The system is built for replication and sustainability.

13. Repository plan — application identity

The first repository change is the application-facing identity. It is intended to be the smallest independently checkable diff.

Current file and location| Change
"app.json:3"| Display name becomes "trnv".
"screens/DeckScreen.js:1423"| Wordmark becomes "trnv".
"screens/DeckScreen.js:1424"| Subtitle becomes "variable-speed disc recorder".
"screens/BackPanelScreen.js:124"| Notification text becomes "Notifications are off for trnv. Turn them on in Settings."
"docs/branding.md:17"| Instrument row becomes "trnv".

The app slug and bundle ID are already "trnv" and do not change.

14. Repository plan — file structures

Every library and component subject to the rename is listed below with its current path, target path, exports, and known call sites.

The path convention follows §5. In the audio library, "disc" is the first idea and retains its vowels; the second idea loses its vowels. "tape" leaves the code vocabulary because the object behaves as a variable-speed disc or wheel and is named for what it does.

14.1 Audio library

Current path| Target path| Exports: current → target| Call sites
"lib/audio/tape.js"| "lib/audio/disc.js"| "TAPE_SECONDS" → "DISC_SECONDS" (2400)| "DeckScreen.js:32,591,592,715,761,802,869,946,981,1032,1096"; "StudioContext.js:4,320"
"lib/audio/TapeMixer.js"| "lib/audio/discmxr.js"| "createMixer", "buildItems", "supersedeSkip" unchanged| "DeckScreen.js:10"
"lib/audio/ReverseTape.js"| "lib/audio/discrvrs.js"| "syncReverse", "stopReverse" unchanged| "discmxr.js:4"
"lib/audio/exportReel.js"| "lib/audio/discexprt.js"| "exportReel" → "exportDisc"; "canExport" unchanged| "DeckScreen.js:28,1246"
"components/Reel.js"| "components/disc.js"| "Reel" → "Disc"| Its importer
"components/Sessions/TapeBox.js"| "components/Sessions/discbx.js"| "TapeBox" → "DiscBox"| "SessionsScreen.js:9,107,111,114,120"
"lib/audio/AudioEngine.js"| "lib/audio/audengn.js"| "AudioEngine" unchanged| Its importers
"lib/buildInfo.js"| "lib/buildnf.js"| "buildInfo" → "buildnf"| Its importers
"lib/lockPage.js"| "lib/lockpg.js"| "lockPage" → "lockpg"| Its importers
"lib/audio/takeStore.js"| "lib/audio/takestr.js"| "takeStore" → "takestr"| "recordtk.js"
"lib/audio/recordTake.js"| "lib/audio/recordtk.js"| "recordTake" → "recordtk"| Its importers
"lib/audio/importTake.js"| "lib/audio/importtk.js"| "importTake" → "importtk"| Its importers
"lib/audio/keyShift.js"| "lib/audio/keyshft.js"| "keyShift" → "keyshft"| Its importers
"lib/audio/mixPlan.js"| "lib/audio/mixpln.js"| "mixPlan" → "mixpln"| Its importers

14.2 Components

Current path| Target path| Export: current → target| Call sites
"components/Deck/ChannelStrip.js"| "components/Deck/chanstrp.js"| "ChannelStrip" → "Chanstrp"| Its importers
"components/Deck/TempoRing.js"| "components/Deck/tmprng.js"| "TempoRing" → "Tmprng"| Its importers
"components/EngravedText.js"| "components/engrvdtxt.js"| "EngravedText" → "Engrvdtxt"| Every screen
"components/NavBar.js"| "components/navbr.js"| "NavBar" → "Navbr"| Every screen
"components/RotarySelector.js"| "components/rtryslctr.js"| "RotarySelector" → "Rtryslctr"| Its importers
"components/RubberKey.js"| "components/rubbrky.js"| "RubberKey" → "Rubbrky"| Its importers
"components/ToggleSwitch.js"| "components/tgglswtch.js"| "ToggleSwitch" → "Tgglswtch"| Its importers
"components/TrackLevel.js"| "components/trcklvl.js"| "TrackLevel" → "Trcklvl"| Its importers
"components/WheelDisc.js"| "components/whldsc.js"| "WheelDisc" → "Whldsc"| Its importers

The three files this map leaves unchanged are:

- "components/Slider.js"
- "components/VUMeter.js"
- "components/hardware.js"

15. Repository plan — stored identity

Each persistent key or identifier is renamed with a read of its previous value so existing device data is not orphaned.

The paths in this section are post-rename target paths created by §14.

File and location| Target identity| Preservation mechanism
"store/StudioContext.js:6"| "studio:trnv:v1"| Read previous key, write new key, migrate on first load.
"lib/db.js:13,14"| "trnv.db.pending", "trnv.db.idmap"| Same; rewritten on next save.
"lib/auth.js:18,21"| "trnv.auth.session", "trnv.auth.pendingRevoke"| Same; session survives.
"lib/audio/takestr.js:15"| IndexedDB "trnv-audio"| On first open, if new database is empty, copy every blob from the previous database, then close it.
"lib/audio/recordtk.js:29,81,340"| Worklet "trnv-recorder"| Registered string; both sides change together. Nothing is stored.
"lib/audio/importtk.js:53"| Attribute "data-trnv-import"| Set new attribute and continue listening for the previous one.
"lib/lockpg.js:18,20"| DOM ID "trnv-page-lock"| DOM ID only.
"wrangler.jsonc:3"| Worker name "trnv"| New origin for its own Worker; the published preview is not served from it.
"wrangler.jsonc:23"| Database label "trnv"| Binding resolves by "database_id 003baf0a-…", which does not change; the label is not the identity.
"package.json:18,19"| "d1 execute trnv"| Follows the database label.
"README.md", "db/schema.sql", "docs/*.md"| Current vocabulary| Documentation only.

16. Repository plan — "diffops" under TRNV

The initial implementation is hashing only, without a framework.

"crypto.subtle" in the application produces the same digest representation as the kernel's "sha256:" form.

16.1 Canonical representation

Target: "lib/diffops/canon.js"

Functions:

- "stableStringify(value)" — sorted keys.
- "digest(bytes)" — returns "'sha256:' + hex".

16.2 WEAVE module

Target: "lib/diffops/weave.js"

WEAVE creates the baseline snapshot through a parse, followed by grammar parsing and a tree walk.

"hashSource(source)" gains an audio branch:

"{ kind: 'audio', id, sha256: digest(pcm), frames, sampleRate }"

"snapshot(disc)" returns:

"{ id, sources[], claims[], at }"

The snapshot is immutable once taken.

16.3 RIPPLE module

Target: "lib/diffops/ripple.js"

RIPPLE recursively analyzes what changed. It does not take the snapshot; WEAVE does.

Claim key:

"sourceId + resolved span in frames"

Content identity:

"digest(pcm[start..end])"

Both are computed. "assess(t0, t1)" can therefore distinguish a move from a swap and returns the ten differential names, with "approximate: true" to expose container-level coarseness.

16.4 "dspps" measurement

"dspps" implements the null test, residual, and threshold below which the print is considered the source.

This is where DIFF becomes a measurement of a change rather than a claim about it.

16.5 Document and signal transfer

The document reconstruction capability transfers into TRNV through DSP.

Document → signal

WEAVE takes the snapshot. The snapshot is mapped into frames, with bytes represented in samples and nothing resynthesised. The mapping is bit-exact because the residual must be capable of reaching exactly zero.

Signal → document

The return path rebuilds the bytes and hashes them. A matching digest means the copy is exact.

The check

"dspps" nulls the returned copy against WEAVE's baseline:

- Zero residual and matching digest: same representation, exact copy.
- Non-zero residual: the copy is not exact.

16.6 Transitional state and replay

RIPPLE derives a step sequence between T₀ and T₁.

When replayed against T₀, the sequence must reproduce T₁ exactly, checked by digest.

Exact reproduction is the claim. Replay is its proof.

Minimality is not proven and is not claimed.

16.7 Application seam

"DeckScreen" already has "supersedeSkip" and "buildItems".

The same call that supersedes on a bounce emits T₁.

The status line at "DeckScreen.js:1096" gains the accounted share next to "REMAINING".

No new screen, route, or server is specified for this initial integration.

17. Implementation sequence

0 — Receipt

Before the first edit, record:

- "git rev-parse HEAD"
- "git status --porcelain"
- SHA-256 of every file.

After the last edit, record the same information, plus:

- "git diff --stat"
- Full test output.

No commit and no push.

1 — Face

Implement §13 only. Keep the diff as small as possible.

2 — Modules

Implement §14 by path, including call sites. The test suite must be green.

3 — Identity

Implement §15, including reads of previous keys.

Import an existing disc and hard reload to demonstrate that no take was orphaned.

4 — "diffops"

Implement §16 with tests written first and initially failing.

Required cases:

- Moved take → "relocated".
- Same PCM imported twice → "spuriousnnvtn".
- Missing blob → "silentdrft".

5 — Surface

Expose the ten counts on the deck's status line.

6 — Build and deploy

Run "npm run build:site".

Deploy to the same published preview with a new "requestId".

Record after-hashes and the preview link.

7 — Round trip and replay

Test document → signal → document with matching digests and zero residual.

Then replay the derived steps against T₀ and run the tests identified in §9:

- Determinism.
- Irredundance.
- Per-step minimality.
- Located divergence.

8 — Sweep

Run a case-insensitive search of the tracked tree, excluding "node_modules", "dist", and this file, for the old medium vocabulary and old brand string.

The search must return zero lines. Print the count before and after. Until it is zero, the rename is not complete.

17.1 Untouched functionality

At every implementation step, leave the following unchanged:

- Playback.
- Recording.
- Layering.
- The wheel.
- The loop.
- Print formats.
- Hosting.

18. Established and not established

18.1 Established by test, once implemented

The following are intended to be established by tests after implementation:

- Exact reproduction by replay.
- Determinism across processes.
- Irredundance.
- Per-step minimality within the closed operation set.
- Located divergence.

These are not current test results. They are planned verification outcomes.

18.2 Established by argument, not test

The following are specified or argued architecturally, but are not established by implementation tests:

- Separation of responsibilities.
- Identity by evidence.
- The ten differential names.
- Provenance as recorded fact.
- Abstention as structural.
- The repository rename map, line by line.

18.3 Not established

The following remain unestablished:

- That no shorter sequence exists.
- That steps commute.
- That reproduction generalises across all input classes.
- Minimality across a corpus.
- That an unlogged state was the right state to log.
- That a generated state is desirable merely because it is reachable.
- Whether separate workers provide independent verification.
- Whether every lateral discrepancy is detectable.
- Whether a deployment claim is live without a receipt.
- Whether improved extraction inputs improve downstream results. Model metrics are intended to answer this; the result is not yet established.

19. Handoff

Recognise the architecture. Verify the work. Preserve the distinctions.