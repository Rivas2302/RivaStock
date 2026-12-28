import assert from 'node:assert/strict';
import test from 'node:test';
import { hasSupportedPrices } from '../src/omnichannel/loop.ts';
import type { CatalogBotProduct } from '../src/omnichannel/types.ts';

test('rejects prices without matching public product evidence', () => {
  const products = [{name:'Pava',price:12500.5,category:'Hogar',description:'',availability:'in_stock'}] as CatalogBotProduct[];
  assert.equal(hasSupportedPrices('La Pava cuesta $ 12.500,50.',products),true);
  assert.equal(hasSupportedPrices('La Pava cuesta $ 10.000.',products),false);
  assert.equal(hasSupportedPrices('Cuesta 12000 pesos.',[]),false);
});

test('binds each amount to the named product and exact variant', () => {
  const products = [
    {name:'Auricular S20 Rosa',price:21900,category:'Audio',description:'',availability:'in_stock'},
    {name:'Auricular S20 Azul',price:25900,category:'Audio',description:'',availability:'in_stock'},
  ] as CatalogBotProduct[];
  assert.equal(hasSupportedPrices('Auricular S20 Rosa $21.900 y Auricular S20 Azul $25.900.', products), true);
  assert.equal(hasSupportedPrices('Auricular S20 Rosa $25.900 y Auricular S20 Azul $21.900.', products), false);
  assert.equal(hasSupportedPrices('Auricular S20 Rosa $21.900. Auricular S20 Azul $25.900.', products), true);
  assert.equal(hasSupportedPrices('Auricular S20 Rosa $21.900. Parlante GTS $25.900.', products), false);
  assert.equal(hasSupportedPrices('Auricular S20 $21.900.', products), false);
  assert.equal(hasSupportedPrices('Auricular S20 Rosa, $21.900.', products.slice(0, 1)), true);
  assert.equal(hasSupportedPrices('Auricular S20 Rosa, $21.900.', [{...products[0],price:null}]), false);
  assert.equal(hasSupportedPrices('Auricular S20 Rosa y Azul $21.900 y $25.900.', products), false);
  assert.equal(hasSupportedPrices('Auricular S20 Rosa $21.900,50.', [{...products[0],price:21900.5}]), true);
  assert.equal(hasSupportedPrices('Auricular S20 Rosa $21,900.50.', [{...products[0],price:21900.5}]), true);
  assert.equal(hasSupportedPrices('Opciones disponibles.', products), true);
});
