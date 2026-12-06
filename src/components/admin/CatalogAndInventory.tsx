import React, { useState } from 'react';
import { Edit2, PackagePlus, Plus, Trash2, Upload } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import {
  deleteGameRecord,
  deleteProductRecord,
  restockOrAdjustProduct,
  saveGameRecord,
  saveMediaAsset,
  saveProductRecord,
  toggleGameRecord,
  toggleProductRecord,
} from '../../lib/firestoreService';
import { IMAGE_ASSETS, resolveGameFallbackImage } from '../../lib/seedData';
import {
  compressImageFileToDataUrl,
  formatBDT,
  isSafeImageUrl,
} from '../../lib/utils';
import type { Game, GameCategory, GamePlatform, Product, ProductCategory } from '../../types';
import { SafeImage } from '../SafeImage';

export const CatalogAndInventory: React.FC<{
  section: 'GAMES' | 'PRODUCTS' | 'INVENTORY';
}> = ({ section }) => {
  const {
    games,
    products,
    stations,
    mediaGallery,
    inventoryTransactions,
    staffProfile,
  } = useApp();

  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const [editingGame, setEditingGame] = useState<Partial<Game> | null>(null);
  const [editingProduct, setEditingProduct] = useState<Partial<Product> | null>(null);
  const [restockTarget, setRestockTarget] = useState<Product | null>(null);
  const [restockQty, setRestockQty] = useState('0');
  const [restockType, setRestockType] = useState<'RESTOCK' | 'ADJUSTMENT'>('RESTOCK');
  const [restockNote, setRestockNote] = useState('');

  const handleUploadImageForEntity = async (
    file: File,
    category: 'GAME' | 'PRODUCT',
    title: string,
    onDone: (url: string) => void
  ) => {
    if (!staffProfile) return;
    try {
      const dataUrl = await compressImageFileToDataUrl(file, 800, 0.78);
      await saveMediaAsset({
        title: title || file.name,
        category,
        url: dataUrl,
      });
      onDone(dataUrl);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Image upload failed.');
    }
  };

  const handleSaveGame = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingGame || !staffProfile) return;
    setErrorMsg('');
    try {
      await saveGameRecord({
        ...editingGame,
        name: (editingGame.name || '').trim(),
        category: editingGame.category || 'Action',
        platform: editingGame.platform || 'PS4 / PS5',
        description: (editingGame.description || '').trim(),
        ageRating: (editingGame.ageRating || 'E').trim(),
        isKidsFriendly: Boolean(editingGame.isKidsFriendly),
        coverImageUrl: editingGame.coverImageUrl || '',
        isAvailable: editingGame.isAvailable ?? true,
        assignedStationIds: editingGame.assignedStationIds || stations.map((s) => s.id),
      });
      setSuccessMsg(`Saved game "${editingGame.name}".`);
      setEditingGame(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save game.');
    }
  };

  const handleDeleteGame = async (game: Game) => {
    if (!staffProfile) return;
    try {
      await deleteGameRecord(game.id);
      setSuccessMsg(`Deleted "${game.name}".`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete game.');
    }
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProduct || !staffProfile) return;
    setErrorMsg('');
    try {
      await saveProductRecord({
        ...editingProduct,
        name: (editingProduct.name || '').trim(),
        category: editingProduct.category || 'DRINKS',
        subCategory: (editingProduct.subCategory || 'Other Beverages').trim(),
        price: Math.max(0, Number(editingProduct.price) || 0),
        stockQuantity: Math.max(0, Number(editingProduct.stockQuantity) || 0),
        lowStockThreshold: Math.max(0, Number(editingProduct.lowStockThreshold) || 5),
        imageUrl: editingProduct.imageUrl || '',
        isAvailable: editingProduct.isAvailable ?? true,
      });
      setSuccessMsg(`Saved product "${editingProduct.name}".`);
      setEditingProduct(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save product.');
    }
  };

  const handleDeleteProduct = async (prod: Product) => {
    if (!staffProfile) return;
    try {
      await deleteProductRecord(prod.id);
      setSuccessMsg(`Deleted "${prod.name}".`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete product.');
    }
  };

  const handleSubmitRestock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!restockTarget || !staffProfile) return;
    const qty = Math.max(0, Number(restockQty) || 0);
    const nextStock =
      restockType === 'RESTOCK' ? restockTarget.stockQuantity + qty : qty;
    await restockOrAdjustProduct(
      restockTarget,
      nextStock,
      restockType,
      restockNote || (restockType === 'RESTOCK' ? `Added ${qty} units` : `Adjusted to ${qty}`),
      staffProfile.email,
      staffProfile.role
    );
    setSuccessMsg(`Updated stock for ${restockTarget.name}.`);
    setRestockTarget(null);
    setRestockNote('');
  };

  return (
    <div className="space-y-6">
      {successMsg && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3 text-xs font-medium text-emerald-800">
          {successMsg}
        </div>
      )}
      {errorMsg && (
        <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-xs font-medium text-red-700">
          {errorMsg}
        </div>
      )}

      {section === 'GAMES' && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h1 className="font-display font-bold text-2xl text-slate-900">Game Management</h1>
              <p className="text-xs text-slate-500 mt-0.5">
                Add PlayStation titles, upload cover art, set age ratings, and assign games to stations 01–06.
              </p>
            </div>
            <button
              onClick={() =>
                setEditingGame({
                  name: '',
                  category: 'Action',
                  platform: 'PS4 / PS5',
                  description: '',
                  ageRating: '12+ / T',
                  isKidsFriendly: false,
                  isAvailable: true,
                  assignedStationIds: stations.map((s) => s.id),
                })
              }
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg theme-accent-bg text-xs font-semibold shadow-sm whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              Add New Game
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {games.map((g) => (
              <div
                key={g.id}
                className="theme-surface border theme-border rounded-xl overflow-hidden flex flex-col justify-between shadow-sm"
              >
                <div>
                  <div className="aspect-[16/9] bg-slate-100">
                    <SafeImage
                      src={isSafeImageUrl(g.coverImageUrl) ? g.coverImageUrl : resolveGameFallbackImage(g)}
                      fallbackSrc={resolveGameFallbackImage(g)}
                      alt={g.name}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="p-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="font-display font-bold text-base text-slate-900">{g.name}</h3>
                      <span
                        className={`text-[11px] font-semibold whitespace-nowrap ${
                          g.isAvailable ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        {g.isAvailable ? 'Enabled' : 'Disabled'}
                      </span>
                    </div>
                    <div className="text-xs text-slate-500">
                      {g.category} · {g.platform} · Rated {g.ageRating}
                      {g.isKidsFriendly ? ' · Kids-Safe' : ''}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Stations: {g.assignedStationIds.length} / 6 assigned
                    </div>
                  </div>
                </div>
                <div className="px-4 py-3 border-t theme-border flex items-center justify-between gap-2">
                  <button
                    onClick={async () => {
                      if (!staffProfile) return;
                      try {
                        await toggleGameRecord(g.id);
                      } catch (err) {
                        setErrorMsg(err instanceof Error ? err.message : 'Unable to toggle game.');
                      }
                    }}
                    className="text-xs font-medium text-slate-600 hover:text-slate-900"
                  >
                    {g.isAvailable ? 'Disable' : 'Enable'}
                  </button>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setEditingGame(g)}
                      className="p-1.5 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => handleDeleteGame(g)}
                      className="p-1.5 rounded border border-red-200 bg-white text-red-600 hover:bg-red-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {section === 'PRODUCTS' && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h1 className="font-display font-bold text-2xl text-slate-900">
                Food & Drinks Management
              </h1>
              <p className="text-xs text-slate-500 mt-0.5">
                Manage drinks, chips, biscuits, packaged snacks, pricing, and product imagery.
              </p>
            </div>
            <button
              onClick={() =>
                setEditingProduct({
                  name: '',
                  category: 'DRINKS',
                  subCategory: 'Soft Drinks 500ml',
                  price: 30,
                  stockQuantity: 20,
                  lowStockThreshold: 5,
                  isAvailable: true,
                })
              }
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg theme-accent-bg text-xs font-semibold shadow-sm whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              Add Product
            </button>
          </div>

          <div className="theme-surface border theme-border rounded-xl overflow-hidden shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs tabular-nums">
                <thead className="theme-surface-alt border-b theme-border text-slate-600 uppercase text-[11px]">
                  <tr>
                    <th className="py-3 px-4">Product</th>
                    <th className="py-3 px-4">Category</th>
                    <th className="py-3 px-4 text-right">Price</th>
                    <th className="py-3 px-4 text-right">Stock</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {products.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50">
                      <td className="py-3 px-4 flex items-center gap-3">
                        <SafeImage
                          src={isSafeImageUrl(p.imageUrl) ? p.imageUrl : IMAGE_ASSETS.foodDrinks}
                          fallbackSrc={IMAGE_ASSETS.foodDrinks}
                          alt={p.name}
                          className="w-9 h-9 rounded object-cover border border-slate-200 shrink-0"
                        />
                        <span className="font-semibold text-slate-900">{p.name}</span>
                      </td>
                      <td className="py-3 px-4 text-slate-600">
                        {p.category} · {p.subCategory}
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-bold theme-accent-text">
                        {formatBDT(p.price)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono">
                        <span
                          className={
                            p.stockQuantity <= p.lowStockThreshold
                              ? 'text-red-600 font-bold'
                              : 'text-slate-800'
                          }
                        >
                          {p.stockQuantity}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`font-semibold ${
                            p.isAvailable ? 'text-emerald-700' : 'text-amber-700'
                          }`}
                        >
                          {p.isAvailable ? 'Enabled' : 'Disabled'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right space-x-2">
                        <button
                          onClick={async () => {
                            if (!staffProfile) return;
                            try {
                              await toggleProductRecord(p.id);
                            } catch (err) {
                              setErrorMsg(err instanceof Error ? err.message : 'Unable to toggle product.');
                            }
                          }}
                          className="text-slate-600 hover:text-slate-900 font-medium"
                        >
                          {p.isAvailable ? 'Disable' : 'Enable'}
                        </button>
                        <button
                          onClick={() => setEditingProduct(p)}
                          className="p-1.5 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => handleDeleteProduct(p)}
                          className="p-1.5 rounded border border-red-200 bg-white text-red-600 hover:bg-red-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {section === 'INVENTORY' && (
        <>
          <div>
            <h1 className="font-display font-bold text-2xl text-slate-900">
              Inventory & Stock Control
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Monitor low-stock thresholds, restock deliveries, and audit automatic POS stock deductions.
            </p>
          </div>

          <div className="theme-surface border theme-border rounded-xl overflow-hidden shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs tabular-nums">
                <thead className="theme-surface-alt border-b theme-border text-slate-600 uppercase text-[11px]">
                  <tr>
                    <th className="py-3 px-4">Product</th>
                    <th className="py-3 px-4">Category</th>
                    <th className="py-3 px-4 text-right">Current Stock</th>
                    <th className="py-3 px-4 text-right">Alert Threshold</th>
                    <th className="py-3 px-4">Stock Health</th>
                    <th className="py-3 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {products.map((p) => {
                    const isLow = p.stockQuantity <= p.lowStockThreshold;
                    return (
                      <tr key={p.id} className="hover:bg-slate-50">
                        <td className="py-3 px-4 font-semibold text-slate-900">{p.name}</td>
                        <td className="py-3 px-4 text-slate-500">{p.category}</td>
                        <td className="py-3 px-4 text-right font-mono font-bold text-slate-900">
                          {p.stockQuantity}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-slate-500">
                          {p.lowStockThreshold}
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`font-semibold ${
                              p.stockQuantity === 0
                                ? 'text-red-600'
                                : isLow
                                ? 'text-amber-700'
                                : 'text-emerald-700'
                            }`}
                          >
                            {p.stockQuantity === 0
                              ? 'Out of Stock'
                              : isLow
                              ? 'Low Stock Alert'
                              : 'Healthy'}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            onClick={() => {
                              setRestockTarget(p);
                              setRestockQty('10');
                              setRestockType('RESTOCK');
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded theme-accent-bg font-semibold whitespace-nowrap"
                          >
                            <PackagePlus className="w-3.5 h-3.5" />
                            Update Stock
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="theme-surface border theme-border rounded-xl p-5 space-y-3 shadow-sm">
            <div className="text-sm font-semibold text-slate-900">Recent Inventory Transactions</div>
            <div className="overflow-x-auto max-h-64 overflow-y-auto">
              <table className="w-full text-left text-xs tabular-nums">
                <thead className="border-b theme-border text-slate-500">
                  <tr>
                    <th className="py-2 pr-4">Product</th>
                    <th className="py-2 pr-4">Type</th>
                    <th className="py-2 pr-4 text-right">Delta</th>
                    <th className="py-2 pr-4 text-right">After</th>
                    <th className="py-2 pr-4">Note</th>
                    <th className="py-2">Staff</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {inventoryTransactions.slice(0, 25).map((tx) => (
                    <tr key={tx.id}>
                      <td className="py-2 pr-4 text-slate-900 font-medium">{tx.productName}</td>
                      <td className="py-2 pr-4 text-slate-600">{tx.type}</td>
                      <td
                        className={`py-2 pr-4 text-right font-mono font-bold ${
                          tx.quantityDelta < 0 ? 'text-red-600' : 'text-emerald-700'
                        }`}
                      >
                        {tx.quantityDelta > 0 ? `+${tx.quantityDelta}` : tx.quantityDelta}
                      </td>
                      <td className="py-2 pr-4 text-right font-mono text-slate-800">
                        {tx.newStock}
                      </td>
                      <td className="py-2 pr-4 text-slate-500">{tx.note}</td>
                      <td className="py-2 text-slate-500">{tx.staffEmail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {editingGame && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSaveGame}
            className="theme-surface border theme-border rounded-xl p-6 max-w-lg w-full space-y-4 shadow-xl"
          >
            <h3 className="font-display font-bold text-lg text-slate-900">
              {editingGame.id ? 'Edit Game' : 'Add New Game'}
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Game Name *
                </label>
                <input
                  type="text"
                  required
                  value={editingGame.name || ''}
                  onChange={(e) => setEditingGame({ ...editingGame, name: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                <select
                  value={editingGame.category || 'Action'}
                  onChange={(e) =>
                    setEditingGame({ ...editingGame, category: e.target.value as GameCategory })
                  }
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
                >
                  {['Action', 'Adventure', 'Football', 'Fighting', 'Racing', 'Kids-Friendly'].map(
                    (c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    )
                  )}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Platform</label>
                <select
                  value={editingGame.platform || 'PS4 / PS5'}
                  onChange={(e) =>
                    setEditingGame({ ...editingGame, platform: e.target.value as GamePlatform })
                  }
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
                >
                  <option value="PS4">PS4</option>
                  <option value="PS5">PS5</option>
                  <option value="PS4 / PS5">PS4 / PS5</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Age Rating *
                </label>
                <input
                  type="text"
                  required
                  value={editingGame.ageRating || ''}
                  onChange={(e) => setEditingGame({ ...editingGame, ageRating: e.target.value })}
                  placeholder="e.g., PEGI 7 / E"
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Description</label>
              <textarea
                rows={2}
                value={editingGame.description || ''}
                onChange={(e) => setEditingGame({ ...editingGame, description: e.target.value })}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
              />
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-700">
                Cover Image (Upload or Pick from Gallery)
              </label>
              <div className="flex items-center gap-2">
                <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs text-slate-800 font-medium cursor-pointer whitespace-nowrap">
                  <Upload className="w-3.5 h-3.5" />
                  Upload Image
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) {
                        void handleUploadImageForEntity(
                          f,
                          'GAME',
                          editingGame.name || 'Game Cover',
                          (url) => setEditingGame((prev) => ({ ...prev, coverImageUrl: url }))
                        );
                      }
                    }}
                  />
                </label>
                <select
                  value={editingGame.coverImageUrl || ''}
                  onChange={(e) =>
                    setEditingGame({ ...editingGame, coverImageUrl: e.target.value })
                  }
                  className="flex-1 px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
                >
                  <option value="">Select from Media Gallery...</option>
                  {mediaGallery.map((m) => (
                    <option key={m.id} value={m.url}>
                      {m.title} ({m.category})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Assign to Stations
              </label>
              <div className="grid grid-cols-3 gap-2">
                {stations.map((st) => {
                  const assigned = editingGame.assignedStationIds?.includes(st.id) || false;
                  return (
                    <label
                      key={st.id}
                      className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={assigned}
                        onChange={(e) => {
                          const current = editingGame.assignedStationIds || [];
                          const next = e.target.checked
                            ? [...current, st.id]
                            : current.filter((x) => x !== st.id);
                          setEditingGame({ ...editingGame, assignedStationIds: next });
                        }}
                        className="accent-blue-600"
                      />
                      {st.name}
                    </label>
                  );
                })}
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(editingGame.isKidsFriendly)}
                onChange={(e) =>
                  setEditingGame({ ...editingGame, isKidsFriendly: e.target.checked })
                }
                className="accent-blue-600"
              />
              Kids & Family Friendly (Show in Kids & Family section)
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingGame(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg theme-accent-bg text-xs font-semibold"
              >
                Save Game
              </button>
            </div>
          </form>
        </div>
      )}

      {editingProduct && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSaveProduct}
            className="theme-surface border theme-border rounded-xl p-6 max-w-lg w-full space-y-4 shadow-xl"
          >
            <h3 className="font-display font-bold text-lg text-slate-900">
              {editingProduct.id ? 'Edit Product' : 'Add New Product'}
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Product Name *
                </label>
                <input
                  type="text"
                  required
                  value={editingProduct.name || ''}
                  onChange={(e) => setEditingProduct({ ...editingProduct, name: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                <select
                  value={editingProduct.category || 'DRINKS'}
                  onChange={(e) =>
                    setEditingProduct({
                      ...editingProduct,
                      category: e.target.value as ProductCategory,
                    })
                  }
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
                >
                  <option value="DRINKS">DRINKS</option>
                  <option value="SNACKS">SNACKS</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Sub-Category *
                </label>
                <input
                  type="text"
                  required
                  value={editingProduct.subCategory || ''}
                  onChange={(e) =>
                    setEditingProduct({ ...editingProduct, subCategory: e.target.value })
                  }
                  placeholder="Soft Drinks 500ml, Chips..."
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Selling Price (৳) *
                </label>
                <input
                  type="number"
                  min={0}
                  required
                  value={editingProduct.price ?? 0}
                  onChange={(e) =>
                    setEditingProduct({ ...editingProduct, price: Number(e.target.value) })
                  }
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Stock Quantity *
                </label>
                <input
                  type="number"
                  min={0}
                  required
                  value={editingProduct.stockQuantity ?? 0}
                  onChange={(e) =>
                    setEditingProduct({
                      ...editingProduct,
                      stockQuantity: Number(e.target.value),
                    })
                  }
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Low-Stock Alert Threshold
                </label>
                <input
                  type="number"
                  min={0}
                  required
                  value={editingProduct.lowStockThreshold ?? 5}
                  onChange={(e) =>
                    setEditingProduct({
                      ...editingProduct,
                      lowStockThreshold: Number(e.target.value),
                    })
                  }
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 font-mono"
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-700">Product Image</label>
              <div className="flex items-center gap-2">
                <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs text-slate-800 font-medium cursor-pointer whitespace-nowrap">
                  <Upload className="w-3.5 h-3.5" />
                  Upload Photo
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) {
                        void handleUploadImageForEntity(
                          f,
                          'PRODUCT',
                          editingProduct.name || 'Product Photo',
                          (url) => setEditingProduct((prev) => ({ ...prev, imageUrl: url }))
                        );
                      }
                    }}
                  />
                </label>
                <select
                  value={editingProduct.imageUrl || ''}
                  onChange={(e) =>
                    setEditingProduct({ ...editingProduct, imageUrl: e.target.value })
                  }
                  className="flex-1 px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
                >
                  <option value="">Select from Media Gallery...</option>
                  {mediaGallery.map((m) => (
                    <option key={m.id} value={m.url}>
                      {m.title} ({m.category})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingProduct(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg theme-accent-bg text-xs font-semibold"
              >
                Save Product
              </button>
            </div>
          </form>
        </div>
      )}

      {restockTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSubmitRestock}
            className="theme-surface border theme-border rounded-xl p-6 max-w-md w-full space-y-4 shadow-xl"
          >
            <h3 className="font-display font-bold text-lg text-slate-900">
              Update Stock: {restockTarget.name}
            </h3>
            <p className="text-xs text-slate-500">
              Current Stock:{' '}
              <span className="font-mono font-bold text-slate-900">
                {restockTarget.stockQuantity}
              </span>
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Operation Type
              </label>
              <select
                value={restockType}
                onChange={(e) => setRestockType(e.target.value as 'RESTOCK' | 'ADJUSTMENT')}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
              >
                <option value="RESTOCK">Add Restock Quantity (+)</option>
                <option value="ADJUSTMENT">Set Exact Physical Count (=)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {restockType === 'RESTOCK' ? 'Quantity to Add' : 'New Physical Stock'}
              </label>
              <input
                type="number"
                min={0}
                required
                value={restockQty}
                onChange={(e) => setRestockQty(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Note</label>
              <input
                type="text"
                value={restockNote}
                onChange={(e) => setRestockNote(e.target.value)}
                placeholder="Supplier invoice or stock count note"
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRestockTarget(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg theme-accent-bg text-xs font-semibold"
              >
                Save Stock
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
