import assert from 'node:assert/strict';
import test from 'node:test';
import { hasSupportedPrices } from '../src/omnichannel/loop.ts';
import type { CatalogBotProduct } from '../src/omnichannel/types.ts';

test('rejects prices without matching public product evidence', () => {
  const products = [{name:'Pava',price:12500.5}] as CatalogBotProduct[];
  assert.equal(hasSupportedPrices('La pava cuesta $ 12.500,50.',products),true);
  assert.equal(hasSupportedPrices('La pava cuesta $ 10.000.',products),false);
  assert.equal(hasSupportedPrices('Cuesta 12000 pesos.',[]),false);
});
