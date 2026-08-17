const express = require('express');
const { PrismaClient } = require('@prisma/client');
const { authenticate, authorize } = require('../middleware/auth');

const router = express.Router();
const prisma = new PrismaClient();

// Intent detection
function detectIntent(message) {
  const msg = message.toLowerCase();

  // Emergency
  if (msg.match(/emergency|urgent|serious|critical|ambulance|108|accident|faint|unconscious/)) {
    return 'EMERGENCY';
  }

  // Nearby hospital
  if (msg.match(/hospital|hospitals|clinic|clinics|doctor|nearest|nearby|find.*hospital|hospital.*near/)) {
    if (msg.match(/pharmacy|medicine|drug|chemist/)) return 'NEARBY_PHARMACY';
    return 'NEARBY_HOSPITAL';
  }

  // Pharmacy
  if (msg.match(/pharmacy|pharmacies|medicine|drug|chemist|medical.*shop|tablet|pills/)) {
    return 'NEARBY_PHARMACY';
  }

  // Food
  if (msg.match(/food|eat|meal|hungry|restaurant|hotel|breakfast|lunch|dinner|veg|non.?veg|healthy.*food|food.*near/)) {
    return 'FOOD_RECOMMENDATION';
  }

  // Medicine reminder
  if (msg.match(/remind|reminder|medicine.*time|tablet.*time|dose|dosage|when.*take|take.*medicine/)) {
    return 'MEDICINE_REMINDER';
  }

  // Health record
  if (msg.match(/vaccination|vaccine|health record|my record|blood group|allergy|allergies|prescription|medical history|my health/)) {
    return 'HEALTH_RECORD';
  }

  // General health info
  if (msg.match(/health|symptom|fever|cold|cough|pain|sick|ill|disease|diabetes|bp|blood pressure|sugar/)) {
    return 'GENERAL_HEALTH_INFORMATION';
  }

  return 'GENERAL';
}

// Extract location from message
function extractLocation(message) {
  const locations = ['kochi', 'ernakulam', 'thrissur', 'kozhikode', 'calicut', 'thiruvananthapuram', 'trivandrum'];
  const msg = message.toLowerCase();
  for (const loc of locations) {
    if (msg.includes(loc)) {
      if (loc === 'ernakulam') return 'Kochi';
      if (loc === 'calicut') return 'Kozhikode';
      if (loc === 'trivandrum') return 'Thiruvananthapuram';
      return loc.charAt(0).toUpperCase() + loc.slice(1);
    }
  }
  return null;
}

// Extract price from message
function extractPrice(message) {
  const match = message.match(/₹?\s*(\d+)/);
  return match ? parseInt(match[1]) : null;
}

// Extract food type from message
function extractFoodType(message) {
  const msg = message.toLowerCase();
  if (msg.match(/\bnon.?veg\b|chicken|fish|meat|egg|beef|mutton/)) return 'NON_VEG';
  if (msg.match(/\bveg(etarian)?\b/)) return 'VEG';
  return null;
}

// POST /api/chatbot/message
router.post('/message', authenticate, async (req, res) => {
  try {
    const { message, language = 'English' } = req.body;

    if (!message) {
      return res.status(400).json({ error: 'Message is required' });
    }

    const intent = detectIntent(message);
    const location = extractLocation(message);
    const maxPrice = extractPrice(message);
    const foodType = extractFoodType(message);

    let responseData = null;
    let responseText = '';
    let suggestions = [];

    // Get worker profile for personalized responses
    let worker = null;
    if (req.user.role === 'MIGRANT_WORKER') {
      worker = await prisma.migrantWorker.findUnique({
        where: { userId: req.user.id },
        include: { emergencyContact: true },
      });
    }

    const workerLocation = worker?.currentLocation || 'Kochi';
    const searchLocation = location || workerLocation;

    switch (intent) {
      case 'EMERGENCY':
        responseText = `🚨 **EMERGENCY ALERT**\n\nFor a medical emergency, please:\n\n` +
          `📞 **Call 108** (Kerala Emergency Ambulance) immediately.\n` +
          `📞 **Call 112** (National Emergency Number)\n\n` +
          `I am finding the nearest emergency hospitals for you...`;

        const emergencyFacilities = await prisma.healthcareFacility.findMany({
          where: { emergency: true, location: { contains: searchLocation }, isActive: true },
          orderBy: { distance: 'asc' },
          take: 3,
        });

        responseData = { type: 'EMERGENCY', facilities: emergencyFacilities };
        suggestions = ['Show my emergency QR', 'Show my blood group', 'Find nearest hospital'];
        break;

      case 'NEARBY_HOSPITAL':
        const hospitals = await prisma.healthcareFacility.findMany({
          where: {
            location: { contains: searchLocation },
            type: { in: ['HOSPITAL', 'CLINIC'] },
            isActive: true,
          },
          orderBy: { distance: 'asc' },
          take: 5,
        });

        responseText = `🏥 Here are healthcare facilities near **${searchLocation}**:\n\n` +
          `Showing ${hospitals.length} facilities found. ⚠️ Demo data — distances are approximate.`;
        responseData = { type: 'FACILITIES', facilities: hospitals };
        suggestions = ['Find a pharmacy', 'Show emergency hospitals', 'What food is available nearby?'];
        break;

      case 'NEARBY_PHARMACY':
        const pharmacies = await prisma.healthcareFacility.findMany({
          where: {
            location: { contains: searchLocation },
            type: 'PHARMACY',
            isActive: true,
          },
          orderBy: { distance: 'asc' },
          take: 5,
        });

        responseText = `💊 Here are pharmacies near **${searchLocation}**:\n\n` +
          `Showing ${pharmacies.length} pharmacies found. ⚠️ Demo data.`;
        responseData = { type: 'FACILITIES', facilities: pharmacies };
        suggestions = ['Show my prescription', 'Set medicine reminder', 'Find a hospital'];
        break;

      case 'FOOD_RECOMMENDATION':
        const foodWhere = {
          location: { contains: searchLocation },
          isActive: true,
        };
        if (foodType) foodWhere.type = foodType;
        if (maxPrice) foodWhere.avgPrice = { lte: maxPrice };

        const foodOptions = await prisma.foodOption.findMany({
          where: foodWhere,
          orderBy: { avgPrice: 'asc' },
          take: 6,
        });

        let foodMsg = `🍽️ Here are food options in **${searchLocation}**`;
        if (foodType) foodMsg += ` (${foodType === 'VEG' ? 'Vegetarian' : 'Non-Vegetarian'})`;
        if (maxPrice) foodMsg += ` under ₹${maxPrice}`;
        foodMsg += `:\n\n⚠️ These are general suggestions, not medical dietary prescriptions. For specific dietary needs, consult a healthcare professional.`;

        responseText = foodMsg;
        responseData = { type: 'FOOD', options: foodOptions };
        suggestions = ['Show vegetarian options', 'Find food under ₹100', 'Find a nearby hospital'];
        break;

      case 'MEDICINE_REMINDER':
        if (worker) {
          const reminders = await prisma.medicineReminder.findMany({
            where: { workerId: worker.id, isActive: true },
            orderBy: { reminderTime: 'asc' },
          });
          responseText = `🔔 Here are your active medicine reminders. You can also set a new reminder below.`;
          responseData = { type: 'REMINDERS', reminders };
        } else {
          responseText = `🔔 To view and manage medicine reminders, please log in as a migrant worker.`;
        }
        suggestions = ['Set new reminder', 'Show my medications', 'Show my health record'];
        break;

      case 'HEALTH_RECORD':
        if (worker) {
          const [vaccinations, medications] = await Promise.all([
            prisma.vaccination.findMany({ where: { workerId: worker.id }, orderBy: { vaccinationDate: 'desc' } }),
            prisma.medication.findMany({ where: { workerId: worker.id, isActive: true } }),
          ]);

          responseText = `📋 Here is your health record summary for **${worker.name}**:`;
          responseData = {
            type: 'HEALTH_RECORD',
            worker: {
              name: worker.name,
              bloodGroup: worker.bloodGroup,
              allergies: JSON.parse(worker.allergies || '[]'),
            },
            vaccinations,
            medications,
          };
        } else {
          responseText = `🔐 Please log in as a migrant worker to view your health records.`;
        }
        suggestions = ['Show my medical visits', 'Show vaccinations', 'Show medications'];
        break;

      case 'GENERAL_HEALTH_INFORMATION':
        responseText = `ℹ️ **Health Information**\n\n` +
          `I can provide general health information, but I am **not** able to diagnose conditions or prescribe medicines.\n\n` +
          `For specific health concerns:\n` +
          `✅ Visit a nearby clinic or hospital\n` +
          `✅ Consult a qualified doctor\n` +
          `✅ Call 104 (Health Helpline Kerala)\n\n` +
          `Would you like me to find a nearby healthcare facility for you?`;
        suggestions = ['Find nearby hospital', 'Find nearby clinic', 'Show my health record'];
        break;

      default:
        const langResponses = {
          'Tamil': `வணக்கம்! நான் CareConnect உதவியாளர். நான் உங்களுக்கு மருத்துவ வசதிகள், உணவு வழிகாட்டுதல் மற்றும் உங்கள் சுகாதார பதிவுகளில் உதவ முடியும்.`,
          'Malayalam': `നമസ്കാരം! ഞാൻ CareConnect Assistant ആണ്. ആരോഗ്യ സൗകര്യങ്ങൾ, ഭക്ഷണ നിർദ്ദേശങ്ങൾ, നിങ്ങളുടെ ആരോഗ്യ രേഖകൾ എന്നിവയിൽ ഞാൻ സഹായിക്കാം.`,
          'Hindi': `नमस्ते! मैं CareConnect Assistant हूं। मैं आपको स्वास्थ्य सेवाएं खोजने, भोजन मार्गदर्शन और आपके स्वास्थ्य रिकॉर्ड में मदद कर सकता हूं।`,
        };

        responseText = langResponses[language] ||
          `👋 Hello! I'm **CareConnect Assistant**.\n\nI can help you with:\n` +
          `🏥 Find nearby hospitals and clinics\n` +
          `💊 Find pharmacies\n` +
          `🍽️ Food suggestions near you\n` +
          `📋 View your health records\n` +
          `🔔 Medicine reminders\n` +
          `🚨 Emergency support\n\nWhat would you like help with?`;

        suggestions = ['Find nearby hospital', 'Show my health record', 'What food is available nearby?', 'Set medicine reminder'];
    }

    res.json({
      intent,
      message: responseText,
      data: responseData,
      suggestions,
      language,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.error('Chatbot error:', err);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
