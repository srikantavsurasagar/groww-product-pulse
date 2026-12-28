export function dot(a, b) {
  let total = 0;
  for (let i = 0; i < a.length; i++) total += a[i] * b[i];
  return total;
}

export function squaredDistance(a, b) {
  let total = 0;
  for (let i = 0; i < a.length; i++) {
    const delta = a[i] - b[i];
    total += delta * delta;
  }
  return total;
}

export function cosine(a, b) {
  const denominator = Math.sqrt(dot(a, a)) * Math.sqrt(dot(b, b));
  return denominator === 0 ? 0 : dot(a, b) / denominator;
}

export function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seedCentroids(vectors, k, random) {
  const centroids = [vectors[Math.floor(random() * vectors.length)].slice()];
  while (centroids.length < k) {
    const distances = vectors.map((vector) =>
      Math.min(...centroids.map((centroid) => squaredDistance(vector, centroid))),
    );
    const total = distances.reduce((sum, value) => sum + value, 0);
    let chosen = Math.floor(random() * vectors.length);
    if (total > 0) {
      let target = random() * total;
      for (let i = 0; i < distances.length; i++) {
        target -= distances[i];
        if (target <= 0) {
          chosen = i;
          break;
        }
      }
    }
    centroids.push(vectors[chosen].slice());
  }
  return centroids;
}

function assign(vectors, centroids) {
  return vectors.map((vector) => {
    let best = 0;
    let bestDistance = Infinity;
    centroids.forEach((centroid, index) => {
      const distance = squaredDistance(vector, centroid);
      if (distance < bestDistance) {
        best = index;
        bestDistance = distance;
      }
    });
    return best;
  });
}

function runOnce(vectors, k, random, maxIterations) {
  const dimension = vectors[0].length;
  let centroids = seedCentroids(vectors, k, random);
  let labels = assign(vectors, centroids);
  for (let iteration = 0; iteration < maxIterations; iteration++) {
    const sums = Array.from({ length: k }, () => new Array(dimension).fill(0));
    const counts = new Array(k).fill(0);
    vectors.forEach((vector, i) => {
      counts[labels[i]] += 1;
      for (let d = 0; d < dimension; d++) sums[labels[i]][d] += vector[d];
    });
    centroids = centroids.map((centroid, c) => {
      if (counts[c] > 0) return sums[c].map((value) => value / counts[c]);
      let farthest = 0;
      let farthestDistance = -1;
      vectors.forEach((vector, i) => {
        const distance = squaredDistance(vector, centroids[labels[i]]);
        if (distance > farthestDistance) {
          farthest = i;
          farthestDistance = distance;
        }
      });
      return vectors[farthest].slice();
    });
    const next = assign(vectors, centroids);
    const changed = next.some((label, i) => label !== labels[i]);
    labels = next;
    if (!changed) break;
  }
  const inertia = vectors.reduce(
    (total, vector, i) => total + squaredDistance(vector, centroids[labels[i]]),
    0,
  );
  return { labels, centroids, inertia };
}

export function kmeans(vectors, k, { seed = 1, restarts = 5, maxIterations = 100 } = {}) {
  if (vectors.length === 0) throw new Error("kmeans needs at least one vector");
  const clusters = Math.min(k, vectors.length);
  let best = null;
  for (let restart = 0; restart < restarts; restart++) {
    const result = runOnce(vectors, clusters, mulberry32(seed + restart), maxIterations);
    if (!best || result.inertia < best.inertia) best = result;
  }
  return best;
}
