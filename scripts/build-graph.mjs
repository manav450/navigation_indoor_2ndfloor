import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const floorId = "SECOND_FLOOR";
const mapWidth = 812.52;
const mapHeight = 1247.04;
const sourceMapWidth = 841.89;
const sourceMapHeight = 1190.55;
const previousMapCoordinates = (x, y) => ({
  x: (x / sourceMapWidth) * mapWidth,
  y: (y / sourceMapHeight) * mapHeight,
});
const mapCoordinates = (x, y) => ({ x, y });
const walkablePathMask = JSON.parse(
  await readFile(resolve(root, "src/data/walkable-path-mask.json"), "utf8"),
);
const walkablePathPoints = walkablePathMask.rows.flatMap(([y, ...ranges]) => {
  const points = [];
  for (let index = 0; index < ranges.length; index += 2) {
    for (let x = ranges[index]; x <= ranges[index + 1]; x += 1) {
      points.push({ x, y });
    }
  }
  return points;
});
const graphWalkablePathMask = {
  width: walkablePathMask.width,
  height: walkablePathMask.height,
  metersPerPixel: walkablePathMask.metersPerPixel,
  rows: walkablePathMask.rows.map((row) => row.join(",")).join(";"),
};
const nearestWalkableMapCoordinate = (coordinates) => {
  const targetX = (coordinates.x / mapWidth) * walkablePathMask.width;
  const targetY = (coordinates.y / mapHeight) * walkablePathMask.height;
  let nearest = null;
  let nearestDistance = Infinity;

  for (const point of walkablePathPoints) {
    const distance = Math.hypot(point.x - targetX, point.y - targetY);
    if (distance < nearestDistance) {
      nearest = point;
      nearestDistance = distance;
    }
  }

  return {
    x: (nearest.x / walkablePathMask.width) * mapWidth,
    y: (nearest.y / walkablePathMask.height) * mapHeight,
  };
};

const junctions = [
  ["J01", "West spine south", 446, 960],
  ["J02", "West spine lower", 446, 716],
  ["J03", "West spine middle", 446, 545],
  ["J04", "West spine north", 446, 340],
  ["J05", "West north cross", 340, 340],
  ["J06", "West upper junction", 340, 545],
  ["J07", "West lower junction", 340, 716],
  ["J08", "West south junction", 340, 960],
  ["J09", "East spine south", 536, 960],
  ["J10", "East spine lower", 536, 716],
  ["J11", "East spine middle", 536, 545],
  ["J12", "East spine north", 536, 340],
  ["J13", "East north cross", 640, 340],
  ["J14", "East upper junction", 640, 545],
  ["J15", "East lower junction", 640, 716],
  ["J16", "East south junction", 640, 960],
  ["J17", "West wing end", 250, 545],
  ["J18", "East wing end", 723, 545],
  ["J19", "West lab wing end", 250, 340],
  ["J20", "East lab wing end", 723, 340],
  ["J21", "West N204 upper passage", 340, 684],
  ["J22", "West N204 lower passage", 340, 730],
];

const rooms = [
  ["R01", "N-211A Electrical & Electronics Workshop", "J04", 24, 430.18, 45.03],
  ["R02", "N-211A 4 Labs (ECE, EEE & Physics)", "J04", 13, 430.20, 134.31],
  ["R03", "N-211A Power Systems Lab", "J04", 3, 430.20, 257.55],
  ["R04", "N-210 Dept. of Electronics & Communications", "J04", 14, 429.17, 371.07],
  ["R05", "N-208 ECE Professors Cabins", "J03", 10, 431.35, 426.94],
  ["R06", "N-207 Class Room", "J03", 5, 431.33, 492.16],
  ["R07", "N-206 Class Room", "J02", 16, 431.35, 557.97],
  ["R08", "N-205C Class Room", "J02", 8, 431.35, 647.40],
  ["R09", "N-205B Class Room", "J02", 4, 431.34, 694.88],
  ["R10", "N-205A EEE PG Lab", "J02", 2, 431.35, 723.42],
  ["R11", "N-203 Class Room", "J02", 9, 431.39, 759.42],
  ["R12", "N-202 Class Room", "J02", 21, 431.34, 826.44],
  ["R13", "N-201 Class Room", "J01", 15, 431.37, 893.48],
  ["R14", "S-212B Microwave Lab", "J12", 31, 568.25, 48.56],
  ["R15", "S-212A DSP & Communication Lab", "J12", 22, 568.26, 92.90],
  ["R16", "S-211B Digital Lab", "J12", 12, 568.25, 136.14],
  ["R17", "S-211A Electronics Lab", "J12", 3, 568.30, 258.69],
  ["R18", "S-210B B.Tech VLSI Lab", "J12", 6, 568.27, 291.78],
  ["R19", "S-210A B.Tech VLSI Lab", "J12", 14, 568.28, 368.88],
  ["R20", "S-208 Professors Cabins", "J11", 10, 567.52, 426.51],
  ["R21", "S-207 Class Room", "J11", 9, 567.52, 494.29],
  ["R22", "S-206 Class Room", "J11", 6, 566.76, 562.70],
  ["R23", "S-205C Class Room (MSW)", "J10", 16, 567.48, 645.58],
  ["R24", "S-205B Class Room", "J10", 9, 567.53, 696.06],
  ["R25", "S-205A Opto Electronic & Sensor Lab", "J10", 3, 567.52, 724.81],
  ["R26", "S-203 Class Room", "J10", 9, 566.76, 760.93],
  ["R27", "S-202 Class Room", "J10", 21, 566.76, 825.02],
  ["R28", "S-201 Class Room", "J10", 32, 566.76, 892.42],
  ["R29", "N-209E Class Room", "J05", 5, 291.81, 321.66],
  ["R30", "N-209D Class Room", "J05", 12, 291.83, 392.70],
  ["R31", "N-209C Class Room", "J06", 20, 291.83, 402.77],
  ["R32", "N-209B Class Room", "J06", 12, 291.82, 446.72],
  ["R33", "N-209A Class Room", "J06", 5, 291.80, 526.36],
  ["R34", "S-209A CREATE (Center for Research in Analytics Technologies & Education)", "J13", 8, 706.54, 402.06],
  ["R35", "S-209B IQAC", "J14", 6, 706.58, 524.59],
  ["R36", "S-204G CAD Lab", "J15", 16, 705.85, 635.52],
  ["R37", "S-204B–F Labs", "J15", 30, 705.86, 747.87],
  ["R38", "S-204A Metrology Lab", "J16", 18, 705.84, 846.61],
  ["R39", "N-207C (Br. Abhiram room)", "J03", 5, 81.09, 706.43],
  ["R40", "N-204G Class", "J21", 36, 94.40, 706.42],
  ["R41", "N-204H Class", "J21", 21, 137.69, 706.44],
  ["R42", "N-204(I) Class", "J21", 6, 207.54, 706.42],
  ["R43", "Cabins / computer lab beside N-204I (door 1)", "J21", 4, 255.05, 706.40],
  ["R44", "Cabins / computer lab beside N-204I (door 2)", "J21", 4, 305.26, 706.42],
  ["R45", "N-204E (Br. Abhiram room)", "J22", 4, 85.39, 778.19],
  ["R46", "N-204D Chemistry Dept. – HOD & Staff Room", "J22", 25, 113.94, 779.92],
  ["R47", "N-204C Class Room", "J22", 15, 203.86, 778.91],
  ["R48", "N-204B Class Room", "J22", 8, 255.06, 778.92],
  ["R49", "N-204A Class Room", "J22", 2, 304.14, 778.89],
  ["R50", "A-207A Class Room", "J08", 19, 290.82, 913.26],
  ["R51", "A-207B Class Room", "J08", 9, 290.83, 981.67],
  ["R52", "A-207C M.Tech E-Learning Lab", "J08", 0, 290.78, 1049.46],
  ["R53", "A-201A Lecture Hall", "J16", 19, 705.48, 912.90],
  ["R54", "A-201B Lecture Hall", "J16", 9, 705.48, 981.66],
  ["R55", "A-201C Lecture Hall", "J16", 0, 707.64, 1049.46],
  ["R56", "A-206 AMBA Seminar Room", "J08", 8, 367.48, 1066.42],
  ["R57", "A-205 Language Lab", "J01", 2, 408.23, 1068.24],
  ["R58", "A-203 Lecture Hall (1st Yr M.Tech CS)", "J09", 0, 589.86, 1065.23],
  ["R59", "A-202 Tejas Computing Centre", "J09", 9, 629.47, 1065.22],
  ["R60", "A-204 C.I.R Office / Staff Room", "J01", 12, 498.73, 1089.51],
];

const facilities = [
  ["R61", "Stairs – top centre", "stair", "J04", 3, 496.10, 264.60],
  ["R62", "Stairs – central (upper)", "stair", "J03", 3, 500.30, 511.30],
  ["R63", "Stairs – central (lower)", "stair", "J02", 3, 500.30, 733.40],
  ["R64", "Stairs – right, near S-203", "stair", "J15", 3, 658.30, 759.80],
  ["R65", "Stairs – left, near N-208 / N-209", "stair", "J06", 3, 334.00, 406.60],
  ["R66", "Stairs – right, near S-208 / S-209", "stair", "J14", 3, 666.20, 409.00],
  ["R67", "Stairs – left wing (inside N-204 block)", "stair", "J21", 3, 193.50, 743.20],
  ["R68", "Stairs – bottom left, near N-201", "stair", "J08", 3, 412.90, 1011.50],
  ["R69", "Stairs – bottom right, near S-201", "stair", "J16", 3, 583.50, 1011.50],
  ["R70", "Men’s Washroom (N-209E side)", "washroom", "J05", 3, 264.80, 269.50],
  ["R71", "Women’s Washroom (S-211A side)", "washroom", "J12", 3, 733.40, 269.50],
  ["R72", "Women’s Washroom (S-204G side)", "washroom", "J15", 3, 670.40, 783.90],
  ["R73", "Men’s Washroom (N-204D side)", "washroom", "J22", 3, 69.80, 741.70],
];
const corridors = [
  ["E01", "J01", "J02", 48, "West spine south to West spine lower"],
  ["E02", "J02", "J03", 34, "West spine lower to West spine middle"],
  ["E03", "J03", "J04", 40, "West spine middle to West spine north"],
  ["E04", "J04", "J05", 21, "West spine north to West north cross"],
  ["E05", "J05", "J06", 40, "West north cross to West upper junction"],
  ["E06", "J06", "J07", 34, "West upper junction to West lower junction"],
  ["E07", "J07", "J08", 48, "West lower junction to West south junction"],
  ["E08", "J09", "J10", 48, "East spine south to East spine lower"],
  ["E09", "J10", "J11", 34, "East spine lower to East spine middle"],
  ["E10", "J11", "J12", 40, "East spine middle to East spine north"],
  ["E11", "J12", "J13", 20, "East spine north to East north cross"],
  ["E12", "J13", "J14", 40, "East north cross to East upper junction"],
  ["E13", "J14", "J15", 34, "East upper junction to East lower junction"],
  ["E14", "J15", "J16", 48, "East lower junction to East south junction"],
  ["E15", "J02", "J07", 21, "West spine lower to West lower junction"],
  ["E16", "J03", "J06", 21, "West spine middle to West upper junction"],
  ["E17", "J10", "J15", 20, "East spine lower to East lower junction"],
  ["E18", "J11", "J14", 20, "East spine middle to East upper junction"],
  ["E19", "J17", "J06", 18, "West wing end to West upper junction"],
  ["E20", "J18", "J14", 16, "East wing end to East upper junction"],
  ["E21", "J19", "J05", 18, "West lab wing end to West north cross"],
  ["E22", "J20", "J13", 16, "East lab wing end to East north cross"],
  ["E23", "J04", "J12", 18, "West spine north to East spine north"],
  ["E24", "J03", "J11", 18, "West spine middle to East spine middle"],
  ["E25", "J02", "J10", 18, "West spine lower to East spine lower"],
  ["E26", "J21", "J07", 6, "West N204 upper passage to West lower junction"],
  ["E27", "J07", "J22", 2, "West lower junction to West N204 lower passage"],
];

const entranceEdge = {
  id: "X01",
  from: "MAIN_ENTRANCE",
  to: "J01",
  distanceM: 0,
  segment: "Main Entrance at J01",
  kind: "entrance-access",
  verified: false,
  verificationNote:
    "Entrance placement at J01 was specified by the user; verify the exact physical entrance on site.",
};

const edges = [
  entranceEdge,
  ...corridors.map(([id, from, to, distanceM, segment]) => ({
    id,
    from,
    to,
    distanceM,
    segment,
    kind: "corridor",
    verified: false,
    verificationNote: "Approximate scale estimate from the supplied PDF.",
  })),
  ...rooms.map(([roomId, name, junctionId, distanceM], index) => ({
    id: `A${String(index + 1).padStart(2, "0")}`,
    from: junctionId,
    to: roomId,
    distanceM,
    segment: `Room access to ${name}`,
    kind: "room-access",
    verified: false,
    verificationNote: "Approximate access distance and door-side position; verify on site.",
  })),
  ...facilities.map(([id, name, , junctionId, distanceM], index) => ({
    id: `F${String(index + 1).padStart(2, "0")}`,
    from: junctionId,
    to: id,
    distanceM,
    segment: `Facility access to ${name}`,
    kind: "room-access",
    verified: false,
    verificationNote: "Approximate facility access distance and map position; verify on site.",
  })),
];

const junctionNodes = junctions.map(([id, name, x, y]) => ({
  id,
  type: "junction",
  name,
  floorId,
  mapCoordinates: nearestWalkableMapCoordinate(previousMapCoordinates(x, y)),
}));
const entranceJunction = junctionNodes.find((node) => node.id === "J01");

const nodes = [
  ...junctionNodes,
  {
    id: "MAIN_ENTRANCE",
    type: "entrance",
    name: "Main Entrance",
    floorId,
    mapCoordinates: { ...entranceJunction.mapCoordinates },
    verificationNote:
      "Placed at J01 per user instruction; verify that this is the physical entrance before deployment.",
  },
  ...rooms.map(([id, name, , , x, y]) => ({
    id,
    type: "room",
    name,
    floorId,
    mapCoordinates: mapCoordinates(x, y),
  })),
  ...facilities.map(([id, name, type, , , x, y]) => ({
    id,
    type,
    name,
    floorId,
    mapCoordinates: mapCoordinates(x, y),
  })),
];

const connections = new Map(nodes.map(({ id }) => [id, []]));
for (const edge of edges) {
  connections.get(edge.from).push({
    nodeId: edge.to,
    edgeId: edge.id,
    distanceM: edge.distanceM,
  });
  connections.get(edge.to).push({
    nodeId: edge.from,
    edgeId: edge.id,
    distanceM: edge.distanceM,
  });
}

for (const node of nodes) {
  node.connectedNodes = connections.get(node.id);
}

const graph = {
  floorId,
  floorName: "Second Floor",
  mapImage: "/floor-plan-second-floor.png",
  mapCoordinateSystem: {
    width: mapWidth,
    height: mapHeight,
    units: "PDF points",
    note: "Positions follow the supplied floor plan; access links are approximate.",
  },
  walkablePathMask: graphWalkablePathMask,
  distanceNote:
    "Routes follow the blue walkable-path centerlines traced from floor2_final.pdf. Distances use the plan's approximate scale, and node-to-path access links are approximate. Verify on site before operational use.",
  sourceNote:
    "Place IDs and names are transcribed from node_table.pdf. Room and facility coordinates follow red markers in floor2_final.pdf. Route calculation and geometry follow the blue corridor centerlines; legacy corridor edges are retained only for connectivity metadata. MAIN_ENTRANCE is co-located with J01 per user instruction; verify its physical placement on site.",
  nodes,
  edges,
};

const output = resolve(root, "src/data/hospital-second-floor.json");
await mkdir(dirname(output), { recursive: true });
await writeFile(output, `${JSON.stringify(graph, null, 2)}\n`, "utf8");
console.log(`Wrote ${nodes.length} nodes and ${edges.length} edges to ${output}`);
