// Índices de la malla de 478 puntos de MediaPipe Face Landmarker (468 de la malla + 10 de iris).
// Fuentes: constantes FACE_LANDMARKS_* de @mediapipe/tasks-vision 0.10.21 (Apache-2.0) y las anotaciones
// públicas MESH_ANNOTATIONS de tfjs-models/face-landmarks-detection (Apache-2.0) para los anillos de
// párpado. Se comprobaron sobre los retratos de personajes/ (aristas de ojo y boca en docs/micropersona/img/render-malla.png).
// «Derecho/izquierdo» = del sujeto: el ojo derecho del sujeto sale a la IZQUIERDA de la imagen.

export const N_PUNTOS = 478;
export const N_MALLA = 468;

/** Contornos y anillos de cada ojo. upper/lower comparten las comisuras (primer y último índice). */
export const OJO = {
  der: {
    upper: [33, 246, 161, 160, 159, 158, 157, 173, 133],
    lower: [33, 7, 163, 144, 145, 153, 154, 155, 133],
    upper1: [247, 30, 29, 27, 28, 56, 190],
    upper2: [113, 225, 224, 223, 222, 221, 189],
    lower1: [130, 25, 110, 24, 23, 22, 26, 112, 243],
    lower2: [226, 31, 228, 229, 230, 231, 232, 233, 244],
    iris: [468, 469, 470, 471, 472], // 468 centro; 469 y 471 extremos horizontales; 470/472 verticales
    exterior: 33, interior: 133,
  },
  izq: {
    upper: [263, 466, 388, 387, 386, 385, 384, 398, 362],
    lower: [263, 249, 390, 373, 374, 380, 381, 382, 362],
    upper1: [467, 260, 259, 257, 258, 286, 414],
    upper2: [342, 445, 444, 443, 442, 441, 413],
    lower1: [359, 255, 339, 254, 253, 252, 256, 341, 463],
    lower2: [446, 261, 448, 449, 450, 451, 452, 453, 464],
    iris: [473, 474, 475, 476, 477],
    exterior: 263, interior: 362,
  },
};

/** Labios: columnas emparejadas (índice i de cada lista = misma columna, de comisura derecha a izquierda). */
export const LABIOS = {
  extSup: [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291],
  extInf: [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291],
  intSup: [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308],
  intInf: [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308],
  comisuras: [61, 291],
};

/** Cejas: de dentro (entrecejo) hacia fuera, contorno superior y luego inferior. */
export const CEJA = {
  der: { sup: [107, 66, 105, 63, 70, 156], inf: [55, 65, 52, 53, 46, 35], interior: [107, 55, 66, 65], exterior: [70, 46, 63, 53, 156, 35] },
  izq: { sup: [336, 296, 334, 293, 300, 383], inf: [285, 295, 282, 283, 276, 265], interior: [336, 285, 296, 295], exterior: [300, 276, 293, 283, 383, 265] },
};

export const OVALO = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377,
  152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];

// Sin los puntos casi coincidentes del ala nasal (48/278, 49/279, 102/331): a <3 px de 129/358 se pliegan con la rotación.
export const NARIZ = [168, 6, 197, 195, 5, 4, 1, 19, 94, 2, 98, 327, 64, 294, 129, 358, 220, 440, 45, 275, 218, 438, 141, 370];

/** Piel alrededor de la boca y mandíbula (se mueven con la mandíbula o con la sonrisa). */
export const PERIBUCAL = [164, 165, 391, 167, 393, 92, 322, 186, 410, 57, 287, 43, 273, 106, 335, 182, 406, 83, 313,
  18, 200, 199, 175, 32, 262, 194, 418, 201, 421, 204, 424, 211, 431, 212, 432, 202, 422, 214, 434, 210, 430,
  135, 364, 138, 367, 169, 394, 170, 395, 140, 369, 171, 396, 208, 428, 216, 436, 206, 426];

export const MEJILLAS = [205, 425, 50, 280, 187, 411, 123, 352, 116, 345, 147, 376, 192, 416, 213, 433, 207, 427, 117, 346, 118, 347, 101, 330, 36, 266];

export const FRENTE = [151, 9, 8, 108, 337, 69, 299, 104, 333, 68, 298, 71, 301, 67, 297];

export const PUNTA_NARIZ = 1, MENTON = 152, FRENTE_ALTA = 10, ENTRECEJO = 168;
export const LADO_DER = 234, LADO_IZQ = 454;
