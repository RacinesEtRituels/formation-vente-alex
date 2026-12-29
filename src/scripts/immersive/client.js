import {createPillScene} from './scene.js';
import {compactLayoutQuery} from './scene-config.js';
import {initializeUI} from './ui.js';
// Garder les anciens liens de réservation diffusés avant la refonte.
function redirectLegacyBooking(){
 if(location.hash !== '#register') return false;
 location.replace('/formation-vente#register');
 return true;
}
addEventListener('hashchange',redirectLegacyBooking);
if(!redirectLegacyBooking()) initializeUI(createPillScene,compactLayoutQuery,{
 captions:['Votre temps. Votre métier. Votre choix.','Les possibilités prennent forme.','La décision reste entre vos mains.'],
 partsOpenLabel:'Déployer la scène',partsCloseLabel:'Rapprocher les éléments',
 modules:[
  {kicker:'01 / PILULE BLEUE',title:'Votre quotidien, aujourd’hui.',description:'Vos outils, vos habitudes et les tâches qui se répètent. Le point de départ pour comprendre ce qui mérite d’être simplifié.'},
  {kicker:'02 / PILULE ROUGE',title:'Une autre façon d’avancer.',description:'Des automatisations préparées autour de votre métier : devis, messages et suivi client. Vous choisissez ce qui change et ce qui demande votre validation.'},
  {kicker:'03 / SENRIA',title:'Votre activité, entre vos mains.',description:'Senria vous aide à préparer les actions. Votre jugement et votre accord gardent leur place, avant les envois importants.'}
 ]
});
