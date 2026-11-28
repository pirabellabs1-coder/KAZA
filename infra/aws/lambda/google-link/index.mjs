// =============================================================================
// Kaabo — Authentification personnalisée Cognito (CUSTOM_AUTH) pour la
// connexion Google. Le serveur Kaabo, après avoir vérifié l'ID token Google,
// répond au défi avec une preuve HMAC « <timestamp>.<hmac(secret, user.ts)> ».
// Sans le secret partagé (variable LINK_SECRET), aucune session n'est émise.
// Un même handler sert les trois déclencheurs Cognito.
// =============================================================================
import { createHmac, timingSafeEqual } from "node:crypto";

const MAX_AGE_S = 120;

function validProof(userName, answer) {
  const secret = process.env.LINK_SECRET;
  if (!secret || typeof answer !== "string") return false;
  const [ts, mac] = answer.split(".");
  const t = Number(ts);
  if (!Number.isFinite(t) || Math.abs(Date.now() / 1000 - t) > MAX_AGE_S) return false;
  const expected = createHmac("sha256", secret).update(`${userName}.${ts}`).digest("hex");
  const a = Buffer.from(mac ?? "", "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export const handler = async (event) => {
  switch (event.triggerSource) {
    case "DefineAuthChallenge_Authentication": {
      const session = event.request.session ?? [];
      const last = session[session.length - 1];
      if (session.length === 0) {
        event.response.issueTokens = false;
        event.response.failAuthentication = false;
        event.response.challengeName = "CUSTOM_CHALLENGE";
      } else if (session.length === 1 && last.challengeName === "CUSTOM_CHALLENGE" && last.challengeResult === true) {
        event.response.issueTokens = true;
        event.response.failAuthentication = false;
      } else {
        event.response.issueTokens = false;
        event.response.failAuthentication = true;
      }
      return event;
    }
    case "CreateAuthChallenge_Authentication":
      event.response.publicChallengeParameters = { kind: "GOOGLE_PROOF" };
      event.response.privateChallengeParameters = { kind: "GOOGLE_PROOF" };
      event.response.challengeMetadata = "GOOGLE_PROOF";
      return event;
    case "VerifyAuthChallengeResponse_Authentication":
      event.response.answerCorrect = validProof(event.userName, event.request.challengeAnswer);
      return event;
    default:
      return event;
  }
};
