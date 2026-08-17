const express = require('express');
const { PrismaClient } = require('@prisma/client');

const router = express.Router();
const prisma = new PrismaClient();

// GET /api/food/recommendations?location=Kochi&type=VEG&maxPrice=150
router.get('/recommendations', async (req, res) => {
  try {
    const { location, type, maxPrice } = req.query;

    const where = { isActive: true };
    if (location) where.location = { contains: location };
    if (type && type !== 'ALL') where.type = type;
    if (maxPrice) where.avgPrice = { lte: parseInt(maxPrice) };

    const options = await prisma.foodOption.findMany({
      where,
      orderBy: { avgPrice: 'asc' },
    });

    res.json({
      location: location || 'All',
      type: type || 'All',
      maxPrice: maxPrice || 'No limit',
      count: options.length,
      options,
      note: '⚠️ Demo food suggestions. These are general options, not medical dietary prescriptions. Consult a healthcare professional for specific dietary advice.',
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
