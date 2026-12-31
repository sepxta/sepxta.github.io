// Código fuente de nube.js. Para generarlo: npm i firebase esbuild
// npx esbuild fuente/nube.src.js --bundle --format=esm --minify --target=es2022 --external:./config.js --outfile=nube.js
// Conexión con Firebase: sesión, lectura en vivo y movimientos (todos en transacción).
import {initializeApp} from 'firebase/app';
import {initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, onAuthStateChanged,
  signInWithEmailAndPassword, signOut, sendPasswordResetEmail} from 'firebase/auth';
import {initializeFirestore, collection, doc, getDoc, getDocs, onSnapshot, query, where, orderBy,
  runTransaction, Timestamp} from 'firebase/firestore';
import {config} from './config.js';

const app = initializeApp(config);
const auth = initializeAuth(app, {persistence: [indexedDBLocalPersistence, browserLocalPersistence]});
const db = initializeFirestore(app, {});

export const alUsuario = f => onAuthStateChanged(auth, f);
export const entrar = (correo, clave) => signInWithEmailAndPassword(auth, correo, clave);
export const salir = () => signOut(auth);
export const recuperar = correo => sendPasswordResetEmail(auth, correo);

// Un código puede traer "/" u otros signos que Firestore no acepta como identificador
const ref = (col, codigo) => doc(db, col, 'c_' + encodeURIComponent(codigo));
const rechazo = m => Object.assign(new Error(m), {rechazo: true});

/** Avisa cada cambio del servidor. Lo que viene de la memoria local se ignora: puede estar incompleto. */
const oir = (q, f, error) => onSnapshot(q, {includeMetadataChanges: true}, s => { if (!s.metadata.fromCache) f(s.docs.map(d => ({id: d.id, ...d.data()}))); }, error);
export function escuchar(nombre, f, error) { return oir(collection(db, nombre), f, error); }
const limpiar = v => ({...v, fecha: v.fecha.toDate().toISOString()});
export function escucharVentas(desde, hasta, f, error) {
  return oir(query(collection(db, 'ventas'), where('fecha', '>=', Timestamp.fromDate(desde)), where('fecha', '<', Timestamp.fromDate(hasta)), orderBy('fecha', 'desc')),
    v => f(v.map(limpiar)), error);
}
export async function leerFotos(codigos) {
  const d = await Promise.all(codigos.map(c => getDoc(ref('fotos', c))));
  return d.filter(x => x.exists()).map(x => x.data());
}

/** Aplica un movimiento. El uid evita que un reintento se cuente dos veces. Devuelve los productos que cambiaron. */
export function aplicar(o) {
  const fecha = Timestamp.fromDate(new Date(o.fecha));
  return runTransaction(db, async t => {
    const leer = async r => { const d = await t.get(r); return d.exists() ? d.data() : null; };
    const prod = c => ref('productos', c);

    if (o.accion === 'venta' || o.accion === 'anular') {
      const r = doc(db, 'ventas', o.accion === 'venta' ? o.uid : o.venta), v = await leer(r);
      if (o.accion === 'venta' ? v : !v || v.anulada) return [];
      const items = o.accion === 'venta' ? o.items.map(i => ({codigo: i.codigo, nombre: i.nombre, precio: i.precio, cantidad: i.cantidad,
        unidad: i.unidad || i.codigo, unidades: i.unidades || 1, mayor: !!i.mayor})) : v.items;
      const mover = new Map();
      items.forEach(i => mover.set(i.unidad, (mover.get(i.unidad) || 0) + i.cantidad * i.unidades));
      const cambios = [];
      for (const [codigo, n] of mover) {
        const p = await leer(prod(codigo));
        if (p) cambios.push({...p, stock: p.stock + (o.accion === 'venta' ? -n : n)});
      }
      if (o.accion === 'venta') t.set(r, {fecha, pago: o.pago, paga: o.paga || 0, total: o.total, anulada: false, items});
      else t.update(r, {anulada: true, anuladaEl: fecha});
      cambios.forEach(p => t.update(prod(p.codigo), {stock: p.stock}));
      return cambios;
    }

    const reg = doc(db, 'ingresos', o.uid);
    if (await leer(reg)) return [];

    if (o.accion === 'producto') {
      const p = await leer(prod(o.codigo)), antes = p ? p.stock : 0;
      const n = {codigo: o.codigo, nombre: o.nombre, precio: o.precio, minimo: o.minimo || 0, foto: p?.foto || '',
        mayor: o.mayor ?? p?.mayor ?? 0, mayorDesde: o.mayorDesde ?? p?.mayorDesde ?? 0,
        stock: o.fijar ?? antes + o.cantidad};
      t.set(prod(o.codigo), n);
      t.set(reg, {fecha, tipo: o.fijar != null ? 'Corrección' : 'Ingreso', codigo: o.codigo, nombre: o.nombre, cantidad: n.stock - antes, stock: n.stock});
      return [n];
    }
    if (o.accion === 'caja') {
      const p = await leer(prod(o.unidad)), suelto = await leer(prod(o.codigo));
      if (!p) throw rechazo('No existe el producto que trae la caja');
      const n = {...p, stock: p.stock + o.unidades * o.cantidad};
      t.set(ref('cajas', o.codigo), {codigo: o.codigo, unidad: o.unidad, unidades: o.unidades, precio: o.precio});
      t.update(prod(o.unidad), {stock: n.stock});
      // La caja pudo haberse creado antes como producto suelto
      if (suelto) { t.delete(prod(o.codigo)); t.delete(ref('fotos', o.codigo)); }
      t.set(reg, {fecha, tipo: 'Ingreso', codigo: o.unidad, nombre: p.nombre, cantidad: n.stock - p.stock, stock: n.stock});
      return [n];
    }
    if (o.accion === 'foto') {
      const p = await leer(prod(o.codigo));
      if (!p) return [];
      const version = o.foto ? 'v' + o.uid : '';
      if (o.foto) t.set(ref('fotos', o.codigo), {codigo: o.codigo, version, foto: o.foto}); else t.delete(ref('fotos', o.codigo));
      t.update(prod(o.codigo), {foto: version});
      return [{...p, foto: version}];
    }
    if (o.accion === 'eliminar') {
      const p = o.esCaja ? null : await leer(prod(o.codigo));
      if (o.esCaja) t.delete(ref('cajas', o.codigo));
      else {
        t.delete(prod(o.codigo)); t.delete(ref('fotos', o.codigo));
        (o.cajas || []).forEach(c => t.delete(ref('cajas', c)));
      }
      t.set(reg, {fecha, tipo: 'Eliminado', codigo: o.codigo, nombre: o.nombre || '', cantidad: p ? -p.stock : 0, stock: 0});
      return [];
    }
    throw rechazo('Acción desconocida');
  });
}

/** Copia lo que venía de la planilla. Los productos van al final: si algo se corta, se puede repetir. */
export async function importar({productos, cajas, ventas, fotos}) {
  const lotes = async (lista, tam, f) => {
    for (let i = 0; i < lista.length; i += tam) await runTransaction(db, async t => lista.slice(i, i + tam).forEach(x => f(t, x)));
  };
  const version = new Map(fotos.map(f => [f.codigo, f.version]));
  await lotes(fotos, 20, (b, f) => b.set(ref('fotos', f.codigo), {codigo: f.codigo, version: f.version, foto: f.foto}));
  await lotes(ventas, 200, (b, v) => b.set(doc(db, 'ventas', v.id), {fecha: Timestamp.fromDate(new Date(v.fecha)), pago: v.pago, paga: 0, total: v.total, anulada: v.anulada, items: v.items}));
  await lotes(cajas, 400, (b, c) => b.set(ref('cajas', c.codigo), {codigo: c.codigo, unidad: c.unidad, unidades: c.unidades, precio: c.precio}));
  await lotes(productos, 400, (b, p) => b.set(ref('productos', p.codigo), {codigo: p.codigo, nombre: p.nombre, precio: p.precio, stock: p.stock, minimo: p.minimo || 0, foto: version.get(p.codigo) || ''}));
}

/** Todo menos las fotos, para el respaldo. */
export async function todo() {
  const [productos, cajas, ventas, ingresos] = await Promise.all(['productos', 'cajas', 'ventas', 'ingresos'].map(async n => (await getDocs(collection(db, n))).docs.map(d => ({id: d.id, ...d.data()}))));
  const orden = l => l.map(limpiar).sort((a, b) => a.fecha.localeCompare(b.fecha));
  return {productos, cajas, ventas: orden(ventas), ingresos: orden(ingresos)};
}
