// miracle-bot-config.cjs — réglages préremplis du bouton « Miracle bot » (même principe que config.cjs de Fusion2).
// Appliqués au démarrage SEULEMENT si rien n'est encore enregistré dans la page « Miracle bot » ; les réglages faits ensuite dans la page ont priorité.
// ⚠️ Ce fichier contient le token du bot : dépôt GitHub PRIVÉ uniquement, ne le publiez jamais.
// Utilisez un bot DÉDIÉ à Miracle bot : un même token ne peut être lu que par une seule application à la fois (sinon erreur « Token déjà utilisé »).
module.exports = {
  TOKEN: "8131011456:AAGPWIFCfQoGuSlL-GcAw2s96rLbOn5I_c0",
  SOURCES: ["-1003329818758"],            // canaux à surveiller (plusieurs possibles, 20 au maximum)
  DESTINATIONS: ["-1005820015961"],       // canaux d'envoi des prédictions (plusieurs possibles) : chaque prédiction est envoyée dans tous
  AUTO_START: true,   // active la surveillance toute seule au premier démarrage (une pause manuelle est respectée)
  // Annonce « soyez prêt » envoyée dans le canal d'envoi dès qu'une perte ou un R+3/R+4 arme la prochaine prédiction ; supprimée quand la prédiction est envoyée.
  // Variables : {duree} = écart maximal observé, {mises} = nombre de mises, {conseil} = une phrase de CONSEILS (différente à chaque annonce).
  MESSAGES: {
    "STAKES": 5,
    "MIN_GAPS": 3,
    "ANNONCE": "⚠️ SOYEZ PRÊT !\nUne nouvelle prédiction arrive dans moins de {duree}.\n{conseil}",
    "ANNONCE_SANS_DUREE": "⚠️ SOYEZ PRÊT !\nUne nouvelle prédiction arrive très bientôt.\n{conseil}",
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
