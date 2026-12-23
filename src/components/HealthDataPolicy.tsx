/**
 * The Consumer Health Data Privacy Policy.
 *
 * Deliberately a SEPARATE document rather than a section of a general privacy
 * policy: Washington's My Health My Data Act requires a distinct consumer
 * health data policy, linked in its own right, and Nevada's SB 370 is close
 * enough that one document serves both.
 *
 * Two rules for editing this file. It must describe what the code actually
 * does — the "what we send" list renders from the same `DISCLOSURE_SENDS`
 * constant the consent sheet uses, so the two cannot drift into saying
 * different things. And a material change to what the AI receives means
 * bumping `DISCLOSURE_VERSION`, which re-asks everyone rather than assuming
 * old agreement covers new wording.
 *
 * The "other apps" section (2026-09-28) did not bump it: that route isn't
 * authorized by the AI agreement at all but by ConjureOS's own prompt, per
 * app, before another app's request runs — so re-asking the AI question
 * would authorize nothing. Its lists must match bridge/actions.ts and
 * features/sharedSummary.ts.
 *
 * Plain-language policy written against how the app behaves. Final copy as of
 * 2026-10-01 (POLICY_UPDATED); keep it true when a data flow changes.
 */

import { AI_FEATURES, DISCLOSURE_SENDS, DISCLOSURE_WITHHOLDS } from "../features/aiConsent";
import { useDialog } from "../hooks/useDialog";

/**
 * Last material revision. Shown so a reader can tell what they agreed to.
 *
 * A wording edit that changes nothing sent and names nothing the policy did
 * not already name is not material, and leaves this date (and
 * DISCLOSURE_VERSION) alone. The 2026-10-10 rename is one: the feature this
 * page called "asking the coach from Ask about food" was renamed Ask Health,
 * the same feature sending the same data behind the same agreement, and the
 * withdraw line names Find patterns and Ask Health instead of "analysis",
 * which both were already behind and which withdrawing already stopped.
 *
 * 2026-10-29 is one (ConjureOS #1163, DISCLOSURE_VERSION 3): building a plan,
 * adding food from a description or a photo, and the food estimates
 * ConjureOS's assistant and other apps ask for are behind the AI agreement,
 * and withdrawing it stops them too. The same revision scopes what the AI
 * agreement promises to Conjure Health's own features: ConjureOS's assistant
 * is an AI too, and what it reads through the actions and the summary below was
 * allowed in ConjureOS, not by this agreement.
 *
 * 2026-11-04 is one (ConjureOS #1230, DISCLOSURE_VERSION 4): the owner decided
 * that ConjureOS Chat and its orchestrator use Conjure Health data only under
 * this agreement, and withdrawing it stops them. The paragraph that called
 * that a separate choice is replaced.
 *
 * 2026-12-23 is one (DISCLOSURE_VERSION 5): where symptom and sleep notes are
 * kept, a plan made without the AI after the safety check, and the latest
 * weight for Ask Health.
 */
export const POLICY_UPDATED = "2026-12-23";

export function HealthDataPolicy({ onClose }: { onClose: () => void }) {
  const { layer, dialog } = useDialog("Consumer Health Data Privacy", onClose);
  return (
    <div className="sheet-backdrop" {...layer}>
      <div className="sheet policy" {...dialog}>
        <header className="sheet-head">
          <h2>Consumer Health Data Privacy</h2>
        </header>

        <div className="sheet-body policy-body">
          <p className="muted small">Last updated {POLICY_UPDATED}.</p>

          <h3>What this covers</h3>
          <p>
            Conjure Health records things about your body: what you ate, what you weigh, how
            you slept, how much you drank, symptoms you noticed, and exercise you did. Some
            privacy laws call this <strong>consumer health data</strong>. This page explains
            what happens to it.
          </p>
          <p>
            Conjure Health is made by ConjureOS LLC. It is not a doctor, a clinic, an insurer, or
            any other kind of healthcare provider, and it is not part of one. That means your entries here are
            not medical records and HIPAA does not apply to them. The protections described
            on this page are the ones we actually implement, not ones HIPAA imposes on us.
          </p>

          <h3>Where it lives</h3>
          <p>
            Your journal is stored on your device and in your own ConjureOS account, so it can
            follow you between devices you sign in on. Other people cannot see it, unless you
            let another app read it (below). ConjureOS LLC can access stored data only to run
            and secure the service, or when the law requires it. It is never sold, and it is
            never used for advertising or marketing, by us or by anyone we send it to.
          </p>

          <h3>When it leaves</h3>
          <p>
            Only when you use a feature that needs it. Nothing is sent on a schedule.
          </p>

          <h4>To an AI, only with your agreement</h4>
          <p>
            These features of Conjure Health send what they need to an AI. They send only when
            you use one of them, or when ConjureOS's assistant or another app asks Conjure Health
            for a food estimate, and only after you have agreed to what they send. One agreement
            covers all of them.
          </p>
          <ul className="consent-list consent-features">
            {AI_FEATURES.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
          <p>The AI receives:</p>
          <ul className="consent-list">
            {DISCLOSURE_SENDS.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <p>It does not receive:</p>
          <ul className="consent-list withheld">
            {DISCLOSURE_WITHHOLDS.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>

          <h4>To food databases, when you look a food up</h4>
          <p>
            <strong>Barcodes and food search</strong> look up the food in the shared ConjureOS
            food database, then in Open Food Facts and USDA FoodData Central. Only the barcode or
            the search words are sent, nothing about you. When you correct a food, or save one
            read from a photo of its package, it is also sent to the shared database and linked
            to your account so we can stop abuse. Other people see it only if we approve it, and
            never see who added it.
          </p>

          <h4>To other apps on ConjureOS, when you allow them</h4>
          <p>
            Other apps you install on ConjureOS, and ConjureOS's own assistant, can ask Conjure
            Health for your data or add to it: a recipe app checking how many calories you
            have left, say, or a fitness app adding a run. ConjureOS asks you before another
            app's request goes through, and you choose to allow it once, always, or not at
            all. ConjureOS's assistant acts when you ask it to. To answer, ConjureOS may start
            Conjure Health in the background.
          </p>
          <p>
            ConjureOS's assistant is itself an AI: what it reads here goes to ConjureOS's AI
            provider so it can answer you. ConjureOS Chat sends your Conjure Health data to an AI
            only under this agreement. Withdrawing it stops Chat from using that data too. It
            also reads only what you allow in ConjureOS.
          </p>
          <p>What they can read:</p>
          <ul className="consent-list">
            <li>What you ate: foods, calories, protein, carbs and fat, and your daily targets</li>
            <li>Your exercise, water and sleep totals, and your weigh-ins</li>
            <li>Symptoms you logged, with the severity and time</li>
            <li>
              A short summary of your food, water and exercise for the last 14 days, which
              ConjureOS reads to answer a question when nothing else fits
            </li>
          </ul>
          <p>What they never get:</p>
          <ul className="consent-list withheld">
            <li>The free-text notes on your symptoms and sleep</li>
            <li>Your profile, your plan's details, or your AI agreement</li>
            <li>Why you have no calorie target, if you don't have one</li>
          </ul>
          <p>
            They can add entries (a food, a drink, a workout), correct them, and remove one entry
            at a time. They cannot change your targets or plan, and cannot clear a history.
            Once another app has your data, what it does with it is up to that app and its
            own policy.
          </p>

          <h3>Apple Health and Health Connect</h3>
          <p>
            On the ConjureOS phone app, Conjure Health can read from Apple Health (iPhone) or Health
            Connect (Android) if you allow it. ConjureOS asks you first, then your phone shows
            its own Health screen where you choose what to share. Conjure Health reads one kind of
            data: your workouts and the energy they burned, to count the exercise you did on your calorie ring. It never writes anything to
            Apple Health or Health Connect, never puts what it reads in iCloud Drive or
            CloudKit, and never uses it for advertising, marketing or anything other than your
            own health and fitness tracking. You can stop it at any time in your phone's Health
            settings, or in ConjureOS under Settings, Manage apps.
          </p>

          <h3>Who processes it</h3>
          <p>
            AI requests go through ConjureOS. By default they are sent to{" "}
            <strong>Anthropic</strong>, our AI provider, which processes them to produce the
            answer and, under its commercial terms, does not train its models on them. If you
            have added your own AI provider key in ConjureOS Settings, requests go to that
            provider instead, under your own agreement with them. Apart from that and the other
            apps you allow, above, we do not disclose your health data to anyone, except where
            the law requires it.
          </p>

          <h3>Your choices and rights</h3>
          <ul className="consent-list">
            <li>
              Conjure Health collects nothing until you agree on its first screen. You can
              withdraw that agreement at any time in Settings, under Privacy, and collection
              stops at once.
            </li>
            <li>
              Conjure Health sends nothing to the AI until you agree to it. The first time you
              use one of its features that needs the AI, you are shown exactly what would be sent
              and can decline. ConjureOS Chat reads your data only under that same agreement.
            </li>
            <li>
              Other apps get nothing until you allow them. You can turn app-to-app connections
              off entirely in ConjureOS Settings → Apps.
            </li>
            <li>
              The free-text note on a symptom is a separate choice, off unless you turn it on.
            </li>
            <li>
              You can withdraw your agreement at any time in Settings → Privacy. Every Conjure
              Health feature that uses the AI stops sending anything at once, and to use them
              again you agree again. Withdrawing cannot recall something already sent.
            </li>
            <li>
              In Settings → Reset health data you can delete your journal, one kind at a time or
              all of it, or delete everything: your journal, plan, profile and saved foods.
              Deleting is permanent: it leaves the app at once, and ConjureOS's storage within
              about a week. The record of what you agreed to is kept, and so is any food
              you sent to the shared food database.
            </li>
            <li>
              Your safety check answers stay with your profile when you clear or replace a plan,
              so that the app never sets a calorie target they rule out. Answering again, in Edit
              plan or when you build a new one, changes them, and Delete everything removes them.
            </li>
            <li>
              To ask what we hold about you, get a copy of it, or delete it along with your
              ConjureOS account, email{" "}
              <a href="mailto:abuse@conjureos.com">abuse@conjureos.com</a>. We answer within 45
              days. If we turn down a request, reply to ask us to reconsider; if you live in
              Washington and still disagree, you can contact the Washington State Attorney
              General.
            </li>
          </ul>

          <h3>If something goes wrong</h3>
          <p>
            If health data is ever exposed to someone who should not have it, we will tell you
            and any regulator we are required to notify. Report a concern from Settings, or
            through your ConjureOS account.
          </p>

          <h3>Contact</h3>
          <p>
            ConjureOS LLC, Ohio, USA.{" "}
            <a href="mailto:abuse@conjureos.com">abuse@conjureos.com</a>. This page sits
            alongside the ConjureOS{" "}
            <a href="https://www.conjureos.com/privacy.html" target="_blank" rel="noreferrer">
              privacy policy
            </a>
            , which covers your ConjureOS account as a whole.
          </p>
        </div>

        <footer className="sheet-foot">
          <button className="btn" onClick={onClose}>
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}
