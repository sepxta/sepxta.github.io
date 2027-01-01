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
export function escucharCuentas(desde, hasta, f, error) {
  return oir(query(collection(db, 'cuentas'), where('fecha', '>=', Timestamp.fromDate(desde)), where('fecha', '<', Timestamp.fromDate(hasta))), v => f(v.map(limpiar)), error);
}
export function escucharCliente(cliente, f, error) {
  return oir(query(collection(db, 'cuentas'), where('cliente', '==', cliente)), v => f(v.map(limpiar)), error);
}
export async function leerFotos(codigos) {
  const d = await Promise.all(codigos.map(c => getDoc(ref('fotos', c))));
  return d.filter(x => x.exists()).map(x => x.data());
}

/** Aplica un movimiento. El uid evita que un reintento se cuente dos veces. Devuelve los productos y el cliente que cambiaron. */
export function aplicar(o) {
  const cambio = (productos = [], cliente = null) => ({productos, cliente});
  const fecha = Timestamp.fromDate(new Date(o.fecha));
  return runTransaction(db, async t => {
    const leer = async r => { const d = await t.get(r); return d.exists() ? d.data() : null; };
    const prod = c => ref('productos', c), cli = id => doc(db, 'clientes', id), mov = id => doc(db, 'cuentas', id);

    if (o.accion === 'venta' || o.accion === 'anular') {
      const r = doc(db, 'ventas', o.accion === 'venta' ? o.uid : o.venta), v = await leer(r);
      if (o.accion === 'venta' ? v : !v || v.anulada) return cambio();
      const items = o.accion === 'venta' ? o.items.map(i => ({codigo: i.codigo, nombre: i.nombre, precio: i.precio, cantidad: i.cantidad,
        unidad: i.unidad || i.codigo, unidades: i.unidades || 1, mayor: !!i.mayor})) : v.items;
      const mover = new Map();
      items.forEach(i => mover.set(i.unidad, (mover.get(i.unidad) || 0) + i.cantidad * i.unidades));
      const cambios = [];
      for (const [codigo, n] of mover) {
        const p = await leer(prod(codigo));
        if (p) cambios.push({...p, stock: p.stock + (o.accion === 'venta' ? -n : n)});
      }
      // Fiado: la venta se suma a la deuda del cliente, y al anularla se descuenta
      const idCliente = o.accion === 'venta' ? o.cliente : v.cliente;
      let c = idCliente ? await leer(cli(idCliente)) : null;
      if (idCliente && !c && o.accion === 'venta') c = {id: idCliente, nombre: o.clienteNombre, telefono: '', deuda: 0};
      if (c) {
        c = {...c, deuda: c.deuda + (o.accion === 'venta' ? o.total : -v.total)};
        t.set(cli(c.id), c);
      }
      if (idCliente) {
        if (o.accion === 'venta') t.set(mov(o.uid), {cliente: idCliente, clienteNombre: c.nombre, fecha, tipo: 'Fiado', monto: o.total, items: items.map(i => ({cantidad: i.cantidad, nombre: i.nombre})), anulada: false});
        else t.update(mov(o.venta), {anulada: true});
      }
      if (o.accion === 'venta') t.set(r, {fecha, pago: o.pago, paga: o.paga || 0, total: o.total, anulada: false, items,
        ...(idCliente && {cliente: idCliente, clienteNombre: c.nombre})});
      else t.update(r, {anulada: true, anuladaEl: fecha});
      cambios.forEach(p => t.update(prod(p.codigo), {stock: p.stock}));
      return cambio(cambios, c);
    }

    if (o.accion === 'cliente') {
      const c = await leer(cli(o.id)), n = {id: o.id, nombre: o.nombre, telefono: o.telefono || '', deuda: c?.deuda || 0};
      t.set(cli(o.id), n);
      return cambio([], n);
    }
    if (o.accion === 'cuenta') {
      if (await leer(mov(o.uid))) return cambio();
      const c = await leer(cli(o.cliente));
      if (!c) throw rechazo('Ese cliente ya no existe');
      const n = {...c, deuda: c.deuda + (o.tipo === 'Abono' ? -o.monto : o.monto)};
      t.set(cli(o.cliente), n);
      t.set(mov(o.uid), {cliente: o.cliente, clienteNombre: c.nombre, fecha, tipo: o.tipo, monto: o.monto, pago: o.pago || '', detalle: o.detalle || '', anulada: false});
      return cambio([], n);
    }
    if (o.accion === 'anularCuenta') {
      const m = await leer(mov(o.mov));
      if (!m || m.anulada || m.tipo === 'Fiado') return cambio();
      const c = await leer(cli(m.cliente)), n = c && {...c, deuda: c.deuda + (m.tipo === 'Abono' ? m.monto : -m.monto)};
      t.update(mov(o.mov), {anulada: true});
      if (n) t.set(cli(m.cliente), n);
      return cambio([], n);
    }
    if (o.accion === 'eliminarCliente') {
      const c = await leer(cli(o.id));
      if (c && c.deuda !== 0) throw rechazo('El cliente todavía tiene una deuda');
      if (c) t.delete(cli(o.id));
      return cambio();
    }

    const reg = doc(db, 'ingresos', o.uid);
    if (await leer(reg)) return cambio();

    if (o.accion === 'producto') {
      const p = await leer(prod(o.codigo)), antes = p ? p.stock : 0;
      const n = {codigo: o.codigo, nombre: o.nombre, precio: o.precio, minimo: o.minimo || 0, foto: p?.foto || '',
        mayor: o.mayor ?? p?.mayor ?? 0, mayorDesde: o.mayorDesde ?? p?.mayorDesde ?? 0,
        stock: o.fijar ?? antes + o.cantidad};
      t.set(prod(o.codigo), n);
      t.set(reg, {fecha, tipo: o.fijar != null ? 'Corrección' : 'Ingreso', codigo: o.codigo, nombre: o.nombre, cantidad: n.stock - antes, stock: n.stock});
      return cambio([n]);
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
      return cambio([n]);
    }
    if (o.accion === 'foto') {
      const p = await leer(prod(o.codigo));
      if (!p) return cambio();
      const version = o.foto ? 'v' + o.uid : '';
      if (o.foto) t.set(ref('fotos', o.codigo), {codigo: o.codigo, version, foto: o.foto}); else t.delete(ref('fotos', o.codigo));
      t.update(prod(o.codigo), {foto: version});
      return cambio([{...p, foto: version}]);
    }
    if (o.accion === 'eliminar') {
      const p = o.esCaja ? null : await leer(prod(o.codigo));
      if (o.esCaja) t.delete(ref('cajas', o.codigo));
      else {
        t.delete(prod(o.codigo)); t.delete(ref('fotos', o.codigo));
        (o.cajas || []).forEach(c => t.delete(ref('cajas', c)));
      }
      t.set(reg, {fecha, tipo: 'Eliminado', codigo: o.codigo, nombre: o.nombre || '', cantidad: p ? -p.stock : 0, stock: 0});
      return cambio();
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
  const [productos, cajas, ventas, ingresos, clientes, cuentas] = await Promise.all(['productos', 'cajas', 'ventas', 'ingresos', 'clientes', 'cuentas'].map(async n => (await getDocs(collection(db, n))).docs.map(d => ({id: d.id, ...d.data()}))));
  const orden = l => l.map(limpiar).sort((a, b) => a.fecha.localeCompare(b.fecha));
  return {productos, cajas, ventas: orden(ventas), ingresos: orden(ingresos), clientes, cuentas: orden(cuentas)};
}
