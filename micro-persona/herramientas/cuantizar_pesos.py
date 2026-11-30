"""Cuantización SOLO DE PESOS para ONNX (preparación offline; Python solo para convertir).
Reemplaza cada peso de Conv / ConvTranspose / MatMul / Gemm / LSTM / Gather (embeddings, siempre w8) por un entero + escala y un nodo
DequantizeLinear delante: la descarga baja de 4 bytes a 1 (w8) o ½ byte (w4) por peso; el cálculo sigue en fp32.
  w8   int8 simétrico por canal de salida (DequantizeLinear con axis, opset ≥ 13)
  w4   int4 simétrico por bloques de B a lo largo del eje de entrada (DequantizeLinear con block_size, opset 21,
       como el INT4 de KittenTTS 2); si ese eje es muy corto (p. ej. convoluciones depthwise), w8 por canal
  dyn8 onnxruntime.quantization.quantize_dynamic (ConvInteger / MatMulInteger: activaciones también en 8 bits)
Uso: python -I cuantizar_pesos.py entrada.onnx salida.onnx --modo w4 [--bloque 64] [--ops Conv,MatMul]
     [--min 4096] [--w8-si REGEX]   (los pesos cuyo nombre o nodo coincidan con REGEX van en w8)
Licencia MIT (JMD Learning, 2026)."""
import argparse, re, sys
import numpy as np
import onnx
from onnx import helper, numpy_helper, TensorProto

a = argparse.ArgumentParser()
a.add_argument('entrada'); a.add_argument('salida')
a.add_argument('--modo', choices=['w8', 'w4', 'dyn8'], required=True)
a.add_argument('--bloque', type=int, default=64)
a.add_argument('--ops', default='Conv,ConvTranspose,MatMul,Gemm,LSTM,Gather')
a.add_argument('--min', type=int, default=4096, help='no cuantiza pesos con menos elementos')
a.add_argument('--w8-si', default=None)
o = a.parse_args()

if o.modo == 'dyn8':
    from onnxruntime.quantization import quantize_dynamic, QuantType
    quantize_dynamic(o.entrada, o.salida, weight_type=QuantType.QUInt8, op_types_to_quantize=[x for x in o.ops.split(',') if x in ('Conv', 'MatMul', 'Gemm')],
                     extra_options={'MatMulConstBOnly': True})
    print('dyn8 listo'); sys.exit()

import ml_dtypes
m = onnx.load(o.entrada)
g = m.graph
inits = {i.name: i for i in g.initializer}
ops = set(o.ops.split(','))
w8_si = re.compile(o.w8_si) if o.w8_si else None

def ejes(n, idx, w):
    """(eje_salida, eje_entrada) del peso según el op."""
    r = w.ndim
    if n.op_type == 'Conv': return 0, 1
    if n.op_type == 'ConvTranspose': return 1, 0
    if n.op_type == 'MatMul': return r - 1, r - 2
    if n.op_type == 'Gemm':
        tb = next((x.i for x in n.attribute if x.name == 'transB'), 0)
        return (0, 1) if tb else (1, 0)
    if n.op_type == 'LSTM': return 1, 2
    if n.op_type == 'Gather': return 0, 1  # tabla de embeddings: escala por fila
    return None

def w8(w, eje):
    red = tuple(i for i in range(w.ndim) if i != eje)
    esc = np.abs(w).max(axis=red) / 127.0
    esc[esc == 0] = 1.0
    forma = [1] * w.ndim; forma[eje] = -1
    q = np.clip(np.round(w / esc.reshape(forma)), -127, 127).astype(np.int8)
    return q, esc.astype(np.float32), {'axis': eje}

def w4(w, eje, B):
    D = w.shape[eje]
    nb = -(-D // B)
    pad = nb * B - D
    wp = np.pad(w, [(0, pad if i == eje else 0) for i in range(w.ndim)]) if pad else w
    forma = list(wp.shape); forma[eje:eje + 1] = [nb, B]
    wb = wp.reshape(forma)
    esc = np.abs(wb).max(axis=eje + 1) / 7.0
    esc[esc == 0] = 1.0
    q = np.clip(np.round(wb / np.expand_dims(esc, eje + 1)), -8, 7).reshape(wp.shape)
    if pad:
        q = np.take(q, range(D), axis=eje)
    return q.astype(ml_dtypes.int4), esc.astype(np.float32), {'axis': eje, 'block_size': B}

hechos, nuevos, antes, despues = {}, [], 0, 0
for n in list(g.node):
    if n.op_type not in ops: continue
    idxs = [1, 2] if n.op_type == 'LSTM' else [0] if n.op_type == 'Gather' else [1]
    for idx in idxs:
        if idx >= len(n.input): continue
        nombre = n.input[idx]
        if nombre in hechos:
            n.input[idx] = hechos[nombre]; continue
        if nombre not in inits: continue
        w = numpy_helper.to_array(inits[nombre])
        if w.dtype != np.float32 or w.size < o.min: continue
        es = ejes(n, idx, w)
        if es is None: continue
        sal, ent = es
        usar8 = o.modo == 'w8' or n.op_type == 'Gather' or (w8_si and (w8_si.search(nombre) or w8_si.search(n.name))) or w.shape[ent] < max(16, o.bloque // 2)
        q, esc, attrs = w8(w, sal) if usar8 else w4(w, ent, o.bloque)
        qn, sn, dn = f'{nombre}_q', f'{nombre}_escala', f'{nombre}_dq'
        nuevos += [numpy_helper.from_array(q, qn), numpy_helper.from_array(esc, sn)]
        g.node.insert(0, helper.make_node('DequantizeLinear', [qn, sn], [dn], name=f'{nombre}_DQ', **attrs))
        g.initializer.remove(inits[nombre])
        antes += w.nbytes; despues += (q.size if usar8 else (q.size + 1) // 2) + esc.nbytes
        hechos[nombre] = dn
        n.input[idx] = dn
g.initializer.extend(nuevos)
# los demás consumidores del mismo peso
for n in g.node:
    for i, x in enumerate(n.input):
        if x in hechos and n.op_type != 'DequantizeLinear': n.input[i] = hechos[x]
if o.modo == 'w4':
    for op in m.opset_import:
        if op.domain in ('', 'ai.onnx') and op.version < 21: op.version = 21
onnx.save(m, o.salida)
print(f'{o.modo}: {len(hechos)} pesos cuantizados, {antes / 1e6:.1f} MB → {despues / 1e6:.1f} MB')
