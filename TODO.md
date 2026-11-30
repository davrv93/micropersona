# TODO

Plan de trabajo de las sesiones del **1 y 2 de diciembre de 2026**. Marca cada punto al terminarlo.

## 1 de diciembre · Expresiones más realistas y cambios de humor

### Expresiones más realistas
- [ ] Sonrisa auténtica (sonrisa de Duchenne): además de las comisuras, que suban las mejillas y se cierre un poco el párpado inferior.
- [ ] Asimetría leve: ninguna expresión idéntica en los dos lados de la cara (sonrisa y cejas).
- [ ] Transiciones naturales entre emociones: anticipación, pico y relajación, sin cambios lineales.
- [ ] Más gestos de cejas: levantar una sola, fruncir al concentrarse mientras piensa.
- [ ] Mirada con intención: la persona sintética mira a un lado cuando recuerda y mantiene el contacto visual cuando escucha.
- [ ] Cabeza que acompaña la emoción: se inclina con empatía cuando hay preocupación y asiente cuando hay alegría.
- [ ] Hoja de render de todas las emociones con los 3 personajes (`render-hojas`) y revisión a ojo: sin pliegues ni deformaciones.

### Cambios de humor
- [ ] Estado de ánimo que dura toda la conversación: valencia (agradable o desagradable) y activación (calma o energía), según el modelo circumplejo de Russell (1980).
- [ ] El humor cambia con lo que dice la persona: el sentimiento se acumula y se desvanece con el tiempo (`conversation/sentimiento.js`).
- [ ] El humor se nota en:
  - la expresión de reposo;
  - la velocidad de la voz (Kokoro `speed`);
  - la calidez y la extensión de las respuestas, en el prompt.
- [ ] La personalidad del personaje fija el humor base y cuánto puede cambiar.
- [ ] Indicador opcional en la sala: «animado», «sereno», «preocupado».
- [ ] Pruebas unitarias del humor: sube con buenas noticias, baja con problemas y vuelve al humor base.

## 2 de diciembre · Documentos (PDF, Word, Excel…) y cierre

### Leer documentos en la entrevista
- [ ] Subir archivos en la sala o al crear el personaje, en estos formatos:
  - PDF, con pdf.js (Apache-2.0);
  - Word `.docx`, con mammoth (BSD-2) o leyendo el XML del zip;
  - Excel `.xlsx` y `.csv`, con SheetJS CE (Apache-2.0);
  - `.txt` y `.md`.
- [ ] Todo en el navegador, sin servidor: extraer el texto, partirlo en fragmentos y buscar los relevantes (BM25) para el prompt del modelo pequeño.
- [ ] Que el entrevistador use el documento: «Veo en tu CV que…», «En tu informe dice…».
- [ ] Guardar los documentos en el archivo `.persona` como base de conocimientos del personaje.
- [ ] Límites claros: tamaño y número de páginas máximos, y aviso de privacidad (el archivo nunca sale del equipo).

### Exportar resultados
- [ ] Transcripción y evaluación de la entrevista en PDF, Word (`.docx`) y Excel (`.xlsx`).
- [ ] Modo examen con banco de preguntas cargado desde Excel.

### Otros
- [ ] Más personajes de ejemplo para distintos rubros: admisión, ventas, atención al cliente e idiomas.
- [ ] Guía rápida para integrar el SDK (`micro-persona/sdk/micropersona.js`) en una web propia.
