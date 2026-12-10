// Liaison entre deux cases reliées : un rayon lumineux.
//
// Un trait fin et blanc dans un halo translucide qui respire, un embout sur chaque case, et des
// étincelles qui filent dans les deux sens. Le rayon passe à mi-hauteur des cases, sans ombre
// portée, et s'anime avec le temps de la scène. Contre une case basse (dalle de dégâts,
// Tirelire), l'embout tient sur un pied, faute de flanc où s'appuyer.

import * as THREE from 'three';

const SPARK_SIZE = 0.75 / 7; // un peu moins qu'un mini-cube du décor
const CAP_THICKNESS = 0.06;

const CAP_COLOR = '#1f9fd6';
const HALO_COLOR = '#71dff8';
const CORE_COLOR = '#f2ffff';
const FOOT_COLOR = '#17699a';
const SOLE_COLOR = '#11496d';

// start, end : pied des faces en regard des deux cases reliées (Vector3, y = 0) ;
// height : hauteur des cases ; gradientMap : dégradé de l'ombrage « toon » ;
// feet : { start, end }, vrai pour un bout posé contre une case basse, qui reçoit un pied.
// Retourne { group, update(time) } ; le groupe est à ajouter au plateau.
export function buildBeam({ start, end, height, gradientMap, feet = { start: false, end: false } }) {
  const length = start.distanceTo(end);
  const y = height / 2;

  // Repère local : x court d'une case à l'autre, y monte
  const group = new THREE.Group();
  group.position.copy(start);
  group.rotation.y = Math.atan2(start.z - end.z, end.x - start.x);

  // Le trait et le halo partent du milieu des embouts : leurs bouts restent cachés dedans, même
  // vus de derrière l'embout (au-dessus d'une case basse, où rien d'autre ne les cache)
  const inner = length - CAP_THICKNESS;
  const core = new THREE.Mesh(
    new THREE.BoxGeometry(inner, 0.055, 0.055),
    new THREE.MeshBasicMaterial({ color: CORE_COLOR }),
  );
  core.position.set(length / 2, y, 0);
  // Halo translucide : on voit le plateau à travers
  const haloMaterial = new THREE.MeshBasicMaterial({ color: HALO_COLOR, transparent: true, opacity: 0.3, depthWrite: false });
  const halo = new THREE.Mesh(new THREE.BoxGeometry(inner, 0.2, 0.2), haloMaterial);
  halo.position.copy(core.position);
  group.add(core, halo);

  // Embouts plaqués sur le flanc des deux cases
  const capGeometry = new THREE.BoxGeometry(CAP_THICKNESS, 0.32, 0.32);
  const capMaterial = new THREE.MeshToonMaterial({ color: CAP_COLOR, gradientMap });
  for (const x of [CAP_THICKNESS / 2, length - CAP_THICKNESS / 2]) {
    const cap = new THREE.Mesh(capGeometry, capMaterial);
    cap.position.set(x, y, 0);
    group.add(cap);
  }
  // Pied sous l'embout d'une case basse. `outward` : sens qui s'éloigne de la case, vers le lien.
  const top = y - 0.16; // dessous de l'embout
  if (feet.start) group.add(buildFoot({ face: 0, outward: 1, top, gradientMap }));
  if (feet.end) group.add(buildFoot({ face: length, outward: -1, top, gradientMap }));

  // Étincelles : d'autant plus nombreuses que la liaison est longue, une sur deux dans chaque sens.
  // Au bout de leur course, elles entrent dans l'embout sans ressortir derrière, même en
  // tournant (un cube qui tourne s'étend jusqu'à sa demi-diagonale autour de son centre).
  const sparkGeometry = new THREE.BoxGeometry(SPARK_SIZE, SPARK_SIZE, SPARK_SIZE);
  const sparkMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const sparks = [];
  for (let n = 0; n < Math.max(2, Math.round(length / 1.1)); n++) {
    const spark = new THREE.Mesh(sparkGeometry, sparkMaterial);
    group.add(spark);
    sparks.push(spark);
  }
  const reach = SPARK_SIZE * Math.sqrt(3) / 2;
  const run = length - 2 * reach;

  const update = (time) => {
    const breath = Math.sin(time * 2.2);
    halo.scale.set(1, 1 + breath * 0.12, 1 + breath * 0.12);
    haloMaterial.opacity = 0.28 + breath * 0.07;
    sparks.forEach((spark, n) => {
      const u = (time * 0.35 + n / sparks.length) % 1;
      spark.position.set(reach + (n % 2 === 0 ? u : 1 - u) * run, y, 0);
      spark.rotation.set(time * 2 + n, time * 1.5, 0);
    });
  };
  update(0);
  return { group, update };
}

// Pied d'un embout : une semelle posée au sol (y = 0) et un montant plus sombre jusque sous
// l'embout (`top`). Les deux sont collés au flanc de la case (`face`) et s'étendent vers le
// lien, sans entrer dans la case.
function buildFoot({ face, outward, top, gradientMap }) {
  const foot = new THREE.Group();
  const block = (width, bottom, h, depth, color) => {
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(width, h, depth),
      new THREE.MeshToonMaterial({ color, gradientMap }),
    );
    mesh.position.set(face + outward * width / 2, bottom + h / 2, 0);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    foot.add(mesh);
  };
  block(0.22, 0, 0.04, 0.3, SOLE_COLOR);
  block(CAP_THICKNESS, 0.04, top - 0.04, 0.1, FOOT_COLOR);
  return foot;
}
