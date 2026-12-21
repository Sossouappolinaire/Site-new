// miracle-bot-config.cjs — réglages préremplis du bouton « Miracle bot » (même principe que config.cjs de Fusion2).
// Token : celui du site. Appliqués au démarrage SEULEMENT si rien n'est encore enregistré dans la page « Miracle bot » ; les réglages faits ensuite dans la page ont priorité.
module.exports = {
  SOURCES: ["-1003329818758"],            // canaux à surveiller (plusieurs possibles, 20 au maximum)
  DESTINATIONS: ["-1005820015961"],       // canaux d'envoi des prédictions (plusieurs possibles) : chaque prédiction est envoyée dans tous
  MIN_GAPS_BY_CHANNEL: {},   // nombre minimal d'écarts par canal, ex. { "-1003329818758": 2 } ; sinon MIN_GAPS (3) ci-dessous
  AUTO_START: true,   // active la surveillance toute seule au premier démarrage (une pause manuelle est respectée)
  // Annonce « soyez prêt » envoyée dans le canal d'envoi dès qu'une perte ou un R+3/R+4 arme la prochaine prédiction ; supprimée quand la prédiction est envoyée.
  // Variables : {duree} = écart maximal observé, {mises} = nombre de mises, {conseil} = une phrase de CONSEILS (différente à chaque annonce).
  MESSAGES: {
    "STAKES": 6,
    "MIN_GAPS": 3,
    "DEFAULT_GAP": 600,   // secondes : durée annoncée tant qu'aucun écart (ni moyenne) n'est connu
    "ANNONCE": "✨━━━━━━━━━━━━━━━✨\n🔔 SOYEZ PRÊTS ! 🔔\n✨━━━━━━━━━━━━━━━✨\n\n🎯 Une nouvelle prédiction arrive\n⏳ dans moins de {duree}\n\n{conseil}\n\n⚜️ Restez concentrés et disciplinés ⚜️",
    "ANNONCE_SANS_DUREE": "✨━━━━━━━━━━━━━━━✨\n🔔 SOYEZ PRÊTS ! 🔔\n✨━━━━━━━━━━━━━━━✨\n\n🎯 Une nouvelle prédiction arrive\n⏳ très bientôt\n\n{conseil}\n\n⚜️ Restez concentrés et disciplinés ⚜️",
    "CONSEILS": [
      "💰 Gérez votre mise en tenant compte de votre banque : {mises} mises max.",
      "💰 Adaptez votre mise à votre banque, {mises} mises max.",
      "💰 Préparez votre banque : prévoyez {mises} mises max, pas une de plus.",
      "💰 Misez avec prudence : votre banque doit couvrir {mises} mises max.",
      "💰 Calculez votre mise de départ pour que votre banque tienne sur {mises} mises max.",
      "💰 Ne dépassez pas {mises} mises max et restez dans les limites de votre banque.",
      "💰 Votre banque d’abord : répartissez-la sur {mises} mises max.",
      "💰 Fixez votre mise selon votre banque, avec {mises} mises max au total.",
      "💰 Gardez la tête froide : {mises} mises max, selon votre banque.",
      "💰 Avant de miser, vérifiez que votre banque supporte {mises} mises max.",
      "💰 Une bonne gestion de banque : {mises} mises max, jamais plus.",
      "💰 Restez disciplinés : misez selon votre banque, {mises} mises max."
    ]
  },
};
