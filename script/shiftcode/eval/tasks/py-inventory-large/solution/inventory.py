"""Inventory for the Södermalm roastery shop.

The catalog below is the stock snapshot loaded at opening. Prices are integer öre (1/100 SEK).
Each row is (sku, name, category, price, quantity, reorder_level).
"""

from collections import defaultdict
from dataclasses import dataclass, field

CATALOG = [
    ("SKU-0001", "Smoky Leaf 51", "coffee", 31590, 12, 15),
    ("SKU-0002", "Golden Roast 65", "filters", 17200, 55, 20),
    ("SKU-0003", "Nordic Brew 12", "milk", 175700, 105, 25),
    ("SKU-0004", "Nordic Brew 81", "snacks", 27290, 74, 20),
    ("SKU-0005", "Classic Brew 6", "milk", 56450, 53, 10),
    ("SKU-0006", "Wild Blend 74", "grinders", 231390, 23, 5),
    ("SKU-0007", "Golden Scale 82", "filters", 154400, 70, 5),
    ("SKU-0008", "Golden Roast 80", "filters", 205290, 68, 20),
    ("SKU-0009", "Smoky Mill 75", "syrups", 150050, 31, 10),
    ("SKU-0010", "Amber Brew 11", "snacks", 124890, 63, 15),
    ("SKU-0011", "Amber Mill 37", "snacks", 31800, 65, 20),
    ("SKU-0012", "Dark Pour 20", "syrups", 174600, 85, 5),
    ("SKU-0013", "Wild Scale 41", "kettles", 145390, 63, 25),
    ("SKU-0014", "Velvet Blend 12", "grinders", 196090, 85, 5),
    ("SKU-0015", "Classic Bar 90", "grinders", 238690, 105, 20),
    ("SKU-0016", "Organic Bar 50", "kettles", 11150, 45, 10),
    ("SKU-0017", "Golden Blend 64", "coffee", 91250, 16, 10),
    ("SKU-0018", "Bright Drip 64", "tea", 70050, 51, 25),
    ("SKU-0019", "Organic Leaf 56", "milk", 115990, 53, 15),
    ("SKU-0020", "Frost Drip 30", "cups", 35800, 19, 10),
    ("SKU-0021", "Frost Brew 2", "syrups", 243200, 33, 15),
    ("SKU-0022", "Classic Leaf 54", "milk", 153190, 72, 15),
    ("SKU-0023", "Dark Bar 66", "snacks", 24050, 115, 25),
    ("SKU-0024", "Bright Drip 52", "scales", 44350, 81, 20),
    ("SKU-0025", "Classic Brew 9", "filters", 182300, 14, 15),
    ("SKU-0026", "Golden Roast 14", "coffee", 234000, 68, 5),
    ("SKU-0027", "Smoky Scale 4", "tea", 87090, 48, 10),
    ("SKU-0028", "Frost Press 45", "snacks", 151050, 15, 5),
    ("SKU-0029", "Velvet Mill 62", "syrups", 129600, 18, 5),
    ("SKU-0030", "Amber Pour 95", "grinders", 197990, 20, 25),
    ("SKU-0031", "Classic Brew 68", "kettles", 61990, 69, 5),
    ("SKU-0032", "Wild Press 83", "tea", 108890, 46, 10),
    ("SKU-0033", "Smoky Brew 69", "milk", 207850, 81, 10),
    ("SKU-0034", "Golden Brew 31", "scales", 94700, 66, 20),
    ("SKU-0035", "Smoky Bar 4", "coffee", 116350, 33, 10),
    ("SKU-0036", "Amber Scale 45", "syrups", 145050, 10, 10),
    ("SKU-0037", "Nordic Brew 61", "filters", 140200, 61, 25),
    ("SKU-0038", "Golden Roast 62", "kettles", 36690, 15, 20),
    ("SKU-0039", "Amber Brew 62", "cups", 179690, 42, 5),
    ("SKU-0040", "Amber Drip 60", "scales", 36690, 20, 10),
    ("SKU-0041", "Dark Roast 20", "snacks", 192590, 18, 25),
    ("SKU-0042", "Golden Mill 85", "kettles", 65790, 70, 10),
    ("SKU-0043", "Classic Roast 93", "tea", 217590, 119, 10),
    ("SKU-0044", "Bright Brew 28", "coffee", 105000, 37, 25),
    ("SKU-0045", "Light Scale 42", "grinders", 224850, 106, 10),
    ("SKU-0046", "Classic Bar 46", "syrups", 240890, 53, 25),
    ("SKU-0047", "Dark Kettle 20", "milk", 211000, 111, 20),
    ("SKU-0048", "Dark Scale 1", "cups", 72400, 60, 25),
    ("SKU-0049", "Amber Blend 72", "coffee", 135490, 66, 25),
    ("SKU-0050", "Wild Mill 14", "milk", 25100, 24, 15),
    ("SKU-0051", "Classic Blend 65", "syrups", 231900, 97, 5),
    ("SKU-0052", "Velvet Pour 79", "milk", 211600, 88, 15),
    ("SKU-0053", "Velvet Kettle 69", "syrups", 209800, 89, 25),
    ("SKU-0054", "Organic Kettle 26", "syrups", 58050, 15, 20),
    ("SKU-0055", "Velvet Pour 10", "filters", 177300, 27, 15),
    ("SKU-0056", "Nordic Leaf 92", "kettles", 60450, 113, 10),
    ("SKU-0057", "Velvet Brew 96", "tea", 165050, 20, 10),
    ("SKU-0058", "Dark Bar 56", "milk", 167350, 53, 10),
    ("SKU-0059", "Smoky Pour 12", "kettles", 9850, 70, 20),
    ("SKU-0060", "Velvet Bar 3", "scales", 137690, 79, 15),
    ("SKU-0061", "Wild Blend 15", "filters", 44800, 33, 15),
    ("SKU-0062", "Classic Leaf 35", "cups", 174890, 104, 15),
    ("SKU-0063", "Bright Leaf 69", "milk", 235650, 89, 15),
    ("SKU-0064", "Nordic Press 8", "cups", 176100, 34, 5),
    ("SKU-0065", "Frost Blend 34", "tea", 92900, 33, 5),
    ("SKU-0066", "Velvet Roast 44", "milk", 173050, 79, 10),
    ("SKU-0067", "Classic Kettle 91", "filters", 46700, 33, 5),
    ("SKU-0068", "Dark Brew 40", "grinders", 219400, 37, 20),
    ("SKU-0069", "Wild Cup 23", "grinders", 144000, 32, 5),
    ("SKU-0070", "Classic Roast 94", "milk", 227600, 65, 20),
    ("SKU-0071", "Light Mill 14", "scales", 204690, 106, 20),
    ("SKU-0072", "Wild Press 89", "filters", 95950, 25, 10),
    ("SKU-0073", "Bright Pour 7", "cups", 7700, 80, 15),
    ("SKU-0074", "Bright Leaf 8", "tea", 157990, 85, 15),
    ("SKU-0075", "Golden Brew 89", "grinders", 20450, 23, 10),
    ("SKU-0076", "Organic Mill 1", "grinders", 151050, 70, 15),
    ("SKU-0077", "Light Roast 40", "filters", 147900, 0, 15),
    ("SKU-0078", "Bright Blend 61", "grinders", 207890, 25, 10),
    ("SKU-0079", "Wild Roast 12", "grinders", 38600, 51, 25),
    ("SKU-0080", "Classic Drip 3", "grinders", 126590, 29, 5),
    ("SKU-0081", "Golden Kettle 97", "cups", 246250, 97, 15),
    ("SKU-0082", "Amber Mill 20", "grinders", 61100, 105, 25),
    ("SKU-0083", "Frost Drip 94", "milk", 58990, 96, 25),
    ("SKU-0084", "Golden Roast 88", "snacks", 96000, 3, 5),
    ("SKU-0085", "Dark Cup 47", "tea", 156150, 71, 5),
    ("SKU-0086", "Frost Roast 81", "milk", 102050, 33, 5),
    ("SKU-0087", "Velvet Blend 96", "milk", 221100, 84, 25),
    ("SKU-0088", "Nordic Bar 95", "syrups", 105100, 108, 15),
    ("SKU-0089", "Light Bar 97", "filters", 96490, 83, 20),
    ("SKU-0090", "Velvet Drip 10", "syrups", 119500, 78, 10),
    ("SKU-0091", "Nordic Scale 19", "kettles", 105990, 95, 15),
    ("SKU-0092", "Golden Scale 18", "coffee", 199400, 62, 15),
    ("SKU-0093", "Frost Blend 89", "filters", 202450, 90, 25),
    ("SKU-0094", "Organic Mill 60", "syrups", 50490, 25, 15),
    ("SKU-0095", "Nordic Mill 3", "grinders", 189800, 104, 25),
    ("SKU-0096", "Velvet Press 50", "filters", 88200, 74, 5),
    ("SKU-0097", "Dark Bar 68", "grinders", 149100, 77, 25),
    ("SKU-0098", "Organic Blend 91", "kettles", 96650, 114, 20),
    ("SKU-0099", "Bright Roast 21", "coffee", 203290, 57, 20),
    ("SKU-0100", "Organic Bar 19", "scales", 142750, 40, 5),
    ("SKU-0101", "Smoky Roast 42", "kettles", 165000, 120, 10),
    ("SKU-0102", "Amber Roast 95", "grinders", 105650, 8, 20),
    ("SKU-0103", "Bright Scale 10", "kettles", 177250, 109, 5),
    ("SKU-0104", "Organic Blend 7", "grinders", 62800, 34, 20),
    ("SKU-0105", "Wild Pour 25", "kettles", 177100, 103, 20),
    ("SKU-0106", "Wild Kettle 27", "tea", 22190, 52, 20),
    ("SKU-0107", "Golden Leaf 83", "grinders", 200700, 116, 25),
    ("SKU-0108", "Dark Leaf 61", "scales", 142650, 38, 15),
    ("SKU-0109", "Amber Bar 84", "grinders", 168290, 30, 15),
    ("SKU-0110", "Velvet Kettle 86", "scales", 50900, 82, 10),
    ("SKU-0111", "Nordic Brew 65", "syrups", 227300, 57, 15),
    ("SKU-0112", "Velvet Drip 18", "milk", 80700, 11, 10),
    ("SKU-0113", "Smoky Kettle 12", "kettles", 99850, 33, 25),
    ("SKU-0114", "Light Roast 96", "scales", 158750, 95, 25),
    ("SKU-0115", "Light Drip 35", "kettles", 27350, 35, 25),
    ("SKU-0116", "Smoky Leaf 88", "milk", 218690, 101, 10),
    ("SKU-0117", "Nordic Press 32", "scales", 165690, 57, 20),
    ("SKU-0118", "Organic Roast 17", "coffee", 176090, 97, 20),
    ("SKU-0119", "Golden Mill 1", "tea", 162290, 109, 20),
    ("SKU-0120", "Velvet Brew 14", "filters", 65100, 66, 5),
    ("SKU-0121", "Amber Bar 83", "syrups", 36790, 99, 5),
    ("SKU-0122", "Classic Leaf 30", "snacks", 17290, 91, 15),
    ("SKU-0123", "Dark Cup 33", "milk", 181090, 97, 5),
    ("SKU-0124", "Nordic Blend 39", "milk", 240600, 49, 15),
    ("SKU-0125", "Light Scale 1", "coffee", 222050, 58, 15),
    ("SKU-0126", "Smoky Cup 32", "syrups", 217400, 70, 10),
    ("SKU-0127", "Classic Drip 91", "grinders", 24500, 24, 20),
    ("SKU-0128", "Frost Cup 54", "tea", 107200, 85, 20),
    ("SKU-0129", "Smoky Brew 64", "coffee", 140390, 53, 15),
    ("SKU-0130", "Frost Drip 26", "coffee", 121590, 108, 25),
    ("SKU-0131", "Nordic Brew 64", "filters", 129500, 29, 20),
    ("SKU-0132", "Light Press 98", "grinders", 46590, 63, 25),
    ("SKU-0133", "Dark Brew 63", "scales", 25090, 18, 20),
    ("SKU-0134", "Classic Brew 4", "snacks", 60050, 6, 5),
    ("SKU-0135", "Dark Drip 58", "kettles", 48200, 119, 10),
    ("SKU-0136", "Smoky Brew 24", "milk", 193400, 39, 20),
    ("SKU-0137", "Smoky Pour 57", "cups", 46500, 10, 15),
    ("SKU-0138", "Nordic Pour 54", "tea", 231700, 48, 15),
    ("SKU-0139", "Organic Drip 12", "coffee", 195800, 47, 25),
    ("SKU-0140", "Velvet Brew 42", "kettles", 196200, 80, 20),
    ("SKU-0141", "Light Cup 99", "scales", 18550, 4, 20),
    ("SKU-0142", "Nordic Roast 33", "filters", 27690, 43, 15),
    ("SKU-0143", "Organic Pour 79", "coffee", 109290, 91, 15),
    ("SKU-0144", "Organic Press 1", "snacks", 28600, 105, 10),
    ("SKU-0145", "Nordic Mill 92", "syrups", 160250, 116, 20),
    ("SKU-0146", "Velvet Leaf 64", "cups", 5490, 38, 10),
    ("SKU-0147", "Golden Brew 42", "kettles", 190650, 100, 25),
    ("SKU-0148", "Nordic Kettle 26", "scales", 67400, 52, 5),
    ("SKU-0149", "Frost Roast 62", "milk", 224950, 20, 20),
    ("SKU-0150", "Nordic Blend 34", "snacks", 36300, 12, 20),
    ("SKU-0151", "Velvet Bar 58", "cups", 97800, 53, 20),
    ("SKU-0152", "Golden Cup 31", "milk", 51550, 37, 15),
    ("SKU-0153", "Golden Press 48", "grinders", 108500, 56, 10),
    ("SKU-0154", "Dark Brew 31", "cups", 117190, 24, 15),
    ("SKU-0155", "Nordic Drip 33", "filters", 209790, 29, 5),
    ("SKU-0156", "Frost Mill 5", "tea", 3750, 113, 10),
    ("SKU-0157", "Velvet Pour 6", "grinders", 97200, 6, 10),
    ("SKU-0158", "Golden Scale 25", "tea", 154390, 110, 10),
    ("SKU-0159", "Velvet Scale 34", "coffee", 45290, 76, 25),
    ("SKU-0160", "Smoky Brew 5", "kettles", 141100, 5, 10),
    ("SKU-0161", "Organic Roast 77", "filters", 6550, 52, 15),
    ("SKU-0162", "Dark Scale 40", "tea", 85200, 101, 20),
    ("SKU-0163", "Wild Mill 9", "scales", 43450, 84, 25),
    ("SKU-0164", "Dark Cup 69", "tea", 68950, 89, 15),
    ("SKU-0165", "Bright Press 86", "grinders", 173000, 39, 25),
    ("SKU-0166", "Smoky Drip 54", "coffee", 150990, 25, 20),
    ("SKU-0167", "Amber Drip 27", "coffee", 179700, 54, 5),
    ("SKU-0168", "Nordic Drip 74", "kettles", 190600, 16, 5),
    ("SKU-0169", "Classic Kettle 19", "scales", 38390, 79, 15),
    ("SKU-0170", "Amber Kettle 22", "cups", 144450, 20, 25),
    ("SKU-0171", "Dark Blend 14", "scales", 202800, 38, 10),
    ("SKU-0172", "Classic Mill 41", "coffee", 160700, 115, 25),
    ("SKU-0173", "Amber Leaf 82", "filters", 167590, 108, 10),
    ("SKU-0174", "Velvet Leaf 73", "filters", 18950, 120, 25),
    ("SKU-0175", "Dark Drip 46", "tea", 63100, 92, 10),
    ("SKU-0176", "Classic Kettle 97", "coffee", 134600, 49, 25),
    ("SKU-0177", "Velvet Kettle 81", "grinders", 173950, 74, 10),
    ("SKU-0178", "Bright Drip 85", "kettles", 184990, 56, 10),
    ("SKU-0179", "Classic Roast 80", "syrups", 192400, 57, 25),
    ("SKU-0180", "Velvet Leaf 61", "scales", 45700, 16, 15),
    ("SKU-0181", "Bright Pour 12", "syrups", 208490, 84, 5),
    ("SKU-0182", "Classic Cup 17", "tea", 130490, 65, 5),
    ("SKU-0183", "Classic Kettle 49", "cups", 12400, 78, 5),
    ("SKU-0184", "Light Leaf 63", "grinders", 69590, 100, 10),
    ("SKU-0185", "Nordic Pour 79", "grinders", 66950, 114, 25),
    ("SKU-0186", "Organic Mill 19", "grinders", 207650, 26, 25),
    ("SKU-0187", "Organic Scale 65", "filters", 132550, 4, 10),
    ("SKU-0188", "Dark Drip 21", "grinders", 136150, 21, 15),
    ("SKU-0189", "Nordic Kettle 7", "kettles", 187490, 66, 25),
    ("SKU-0190", "Amber Blend 33", "milk", 163390, 102, 15),
    ("SKU-0191", "Organic Drip 48", "snacks", 61750, 42, 5),
    ("SKU-0192", "Velvet Brew 23", "snacks", 21650, 104, 25),
    ("SKU-0193", "Organic Press 82", "snacks", 129990, 0, 5),
    ("SKU-0194", "Light Leaf 38", "snacks", 178950, 65, 15),
    ("SKU-0195", "Classic Leaf 63", "filters", 20500, 6, 5),
    ("SKU-0196", "Golden Pour 39", "tea", 216150, 68, 10),
    ("SKU-0197", "Bright Scale 39", "snacks", 56600, 46, 25),
    ("SKU-0198", "Velvet Leaf 18", "coffee", 101690, 19, 20),
    ("SKU-0199", "Nordic Blend 82", "cups", 112350, 103, 15),
    ("SKU-0200", "Classic Roast 83", "milk", 145390, 82, 25),
    ("SKU-0201", "Velvet Scale 67", "syrups", 103600, 115, 5),
    ("SKU-0202", "Classic Roast 69", "coffee", 168100, 30, 10),
    ("SKU-0203", "Classic Blend 2", "snacks", 227590, 120, 10),
    ("SKU-0204", "Dark Drip 26", "milk", 209590, 82, 20),
    ("SKU-0205", "Golden Leaf 66", "grinders", 28050, 80, 5),
    ("SKU-0206", "Amber Mill 92", "milk", 4550, 108, 20),
    ("SKU-0207", "Amber Mill 11", "syrups", 73700, 13, 15),
    ("SKU-0208", "Light Cup 5", "tea", 139390, 118, 15),
    ("SKU-0209", "Amber Roast 35", "milk", 180590, 100, 25),
    ("SKU-0210", "Organic Press 83", "filters", 36890, 1, 10),
    ("SKU-0211", "Organic Brew 96", "filters", 67190, 117, 15),
    ("SKU-0212", "Light Drip 43", "snacks", 99850, 116, 25),
    ("SKU-0213", "Velvet Mill 68", "coffee", 12750, 92, 10),
    ("SKU-0214", "Golden Press 28", "scales", 241600, 72, 10),
    ("SKU-0215", "Dark Roast 4", "tea", 45590, 118, 10),
    ("SKU-0216", "Smoky Leaf 90", "coffee", 14500, 17, 5),
    ("SKU-0217", "Amber Blend 95", "coffee", 28890, 97, 15),
    ("SKU-0218", "Light Kettle 86", "tea", 159100, 31, 10),
    ("SKU-0219", "Light Blend 5", "coffee", 37790, 80, 15),
    ("SKU-0220", "Velvet Blend 17", "tea", 85850, 40, 15),
    ("SKU-0221", "Bright Press 3", "kettles", 107050, 6, 15),
    ("SKU-0222", "Smoky Scale 65", "syrups", 119790, 95, 5),
    ("SKU-0223", "Bright Roast 56", "milk", 42150, 60, 5),
    ("SKU-0224", "Wild Scale 28", "tea", 237250, 21, 20),
    ("SKU-0225", "Classic Kettle 26", "grinders", 24000, 44, 20),
    ("SKU-0226", "Nordic Mill 89", "cups", 204490, 44, 25),
    ("SKU-0227", "Organic Scale 21", "grinders", 89890, 29, 20),
    ("SKU-0228", "Dark Blend 82", "tea", 202790, 71, 5),
    ("SKU-0229", "Frost Pour 46", "tea", 166250, 114, 5),
    ("SKU-0230", "Bright Cup 4", "kettles", 86350, 33, 20),
    ("SKU-0231", "Wild Kettle 22", "scales", 97550, 16, 25),
    ("SKU-0232", "Golden Bar 97", "snacks", 15750, 74, 15),
    ("SKU-0233", "Wild Leaf 58", "milk", 134300, 59, 20),
    ("SKU-0234", "Amber Press 75", "filters", 53550, 59, 10),
    ("SKU-0235", "Wild Brew 35", "grinders", 65290, 19, 10),
    ("SKU-0236", "Amber Pour 78", "milk", 144600, 30, 15),
    ("SKU-0237", "Light Press 94", "tea", 69390, 13, 10),
    ("SKU-0238", "Bright Leaf 19", "grinders", 123750, 35, 10),
    ("SKU-0239", "Nordic Cup 14", "grinders", 86450, 59, 5),
    ("SKU-0240", "Classic Drip 56", "filters", 206890, 37, 20),
    ("SKU-0241", "Classic Leaf 33", "snacks", 167600, 94, 10),
    ("SKU-0242", "Bright Bar 74", "snacks", 174400, 85, 25),
    ("SKU-0243", "Light Cup 24", "tea", 187850, 40, 15),
    ("SKU-0244", "Frost Bar 13", "scales", 101150, 91, 10),
    ("SKU-0245", "Organic Drip 62", "syrups", 9990, 109, 20),
    ("SKU-0246", "Wild Cup 85", "cups", 136200, 49, 20),
    ("SKU-0247", "Wild Brew 21", "filters", 214550, 12, 25),
    ("SKU-0248", "Velvet Kettle 27", "syrups", 211600, 81, 15),
    ("SKU-0249", "Wild Pour 53", "syrups", 87990, 23, 20),
    ("SKU-0250", "Wild Blend 94", "snacks", 147590, 7, 15),
    ("SKU-0251", "Organic Drip 52", "coffee", 7300, 53, 20),
    ("SKU-0252", "Frost Bar 87", "kettles", 239550, 13, 10),
    ("SKU-0253", "Organic Bar 52", "milk", 91550, 59, 10),
    ("SKU-0254", "Dark Leaf 9", "filters", 194090, 71, 10),
    ("SKU-0255", "Dark Pour 86", "scales", 193650, 97, 25),
    ("SKU-0256", "Frost Leaf 61", "kettles", 96250, 90, 20),
    ("SKU-0257", "Frost Press 55", "cups", 199100, 103, 15),
    ("SKU-0258", "Smoky Brew 84", "grinders", 133150, 62, 20),
    ("SKU-0259", "Golden Cup 11", "kettles", 64450, 109, 20),
    ("SKU-0260", "Classic Blend 73", "kettles", 59490, 106, 15),
    ("SKU-0261", "Frost Scale 2", "coffee", 87800, 83, 15),
    ("SKU-0262", "Organic Scale 13", "snacks", 60300, 23, 20),
    ("SKU-0263", "Smoky Leaf 27", "scales", 220800, 78, 25),
    ("SKU-0264", "Nordic Cup 71", "grinders", 82750, 88, 10),
    ("SKU-0265", "Wild Blend 95", "syrups", 49890, 15, 15),
    ("SKU-0266", "Bright Brew 18", "syrups", 203890, 7, 20),
    ("SKU-0267", "Velvet Leaf 90", "syrups", 102850, 21, 25),
    ("SKU-0268", "Golden Bar 1", "cups", 133250, 89, 25),
    ("SKU-0269", "Velvet Cup 38", "syrups", 155450, 53, 5),
    ("SKU-0270", "Frost Cup 4", "coffee", 20690, 94, 15),
    ("SKU-0271", "Nordic Kettle 62", "syrups", 61000, 27, 20),
    ("SKU-0272", "Frost Leaf 44", "tea", 151850, 60, 25),
    ("SKU-0273", "Wild Brew 37", "scales", 141950, 32, 25),
    ("SKU-0274", "Classic Press 38", "kettles", 204150, 42, 25),
    ("SKU-0275", "Organic Kettle 45", "filters", 203500, 42, 10),
    ("SKU-0276", "Smoky Bar 39", "cups", 242190, 11, 5),
    ("SKU-0277", "Bright Bar 71", "scales", 225290, 6, 20),
    ("SKU-0278", "Organic Blend 1", "coffee", 79650, 77, 5),
    ("SKU-0279", "Wild Kettle 79", "scales", 62190, 86, 25),
    ("SKU-0280", "Frost Blend 28", "coffee", 189490, 97, 10),
    ("SKU-0281", "Nordic Cup 24", "coffee", 174500, 117, 5),
    ("SKU-0282", "Smoky Leaf 40", "milk", 107550, 23, 20),
    ("SKU-0283", "Classic Pour 3", "scales", 233890, 74, 5),
    ("SKU-0284", "Classic Blend 54", "snacks", 167650, 8, 5),
    ("SKU-0285", "Frost Drip 77", "snacks", 65550, 98, 20),
    ("SKU-0286", "Wild Blend 11", "syrups", 88800, 80, 5),
    ("SKU-0287", "Bright Roast 2", "tea", 38000, 111, 5),
    ("SKU-0288", "Dark Mill 3", "grinders", 234900, 57, 10),
    ("SKU-0289", "Classic Pour 96", "cups", 36450, 80, 25),
    ("SKU-0290", "Amber Mill 59", "grinders", 23490, 4, 5),
    ("SKU-0291", "Classic Roast 84", "snacks", 34550, 39, 15),
    ("SKU-0292", "Amber Scale 22", "syrups", 26350, 47, 25),
    ("SKU-0293", "Amber Mill 61", "cups", 61200, 46, 10),
    ("SKU-0294", "Frost Drip 62", "scales", 187350, 100, 25),
    ("SKU-0295", "Smoky Press 36", "coffee", 247650, 111, 25),
    ("SKU-0296", "Amber Roast 20", "snacks", 128390, 54, 10),
    ("SKU-0297", "Bright Drip 88", "scales", 248300, 103, 20),
    ("SKU-0298", "Organic Bar 1", "kettles", 109650, 54, 10),
    ("SKU-0299", "Golden Roast 37", "cups", 236100, 35, 25),
    ("SKU-0300", "Frost Mill 45", "milk", 36790, 70, 20),
    ("SKU-0301", "Bright Brew 97", "filters", 128690, 7, 20),
    ("SKU-0302", "Velvet Bar 27", "grinders", 242000, 101, 20),
    ("SKU-0303", "Velvet Kettle 12", "milk", 147300, 29, 20),
    ("SKU-0304", "Golden Kettle 34", "milk", 133350, 64, 25),
    ("SKU-0305", "Light Brew 28", "filters", 39600, 103, 15),
    ("SKU-0306", "Smoky Scale 73", "kettles", 166790, 109, 10),
    ("SKU-0307", "Light Roast 64", "kettles", 45350, 80, 20),
    ("SKU-0308", "Nordic Leaf 41", "snacks", 14350, 35, 25),
    ("SKU-0309", "Golden Roast 13", "coffee", 85790, 62, 25),
    ("SKU-0310", "Golden Brew 34", "grinders", 176300, 57, 25),
    ("SKU-0311", "Golden Leaf 33", "coffee", 140600, 23, 20),
    ("SKU-0312", "Nordic Roast 7", "coffee", 230250, 111, 20),
    ("SKU-0313", "Velvet Blend 77", "scales", 51090, 11, 15),
    ("SKU-0314", "Smoky Scale 30", "tea", 209350, 23, 20),
    ("SKU-0315", "Dark Pour 31", "filters", 72400, 120, 15),
    ("SKU-0316", "Smoky Roast 71", "coffee", 21150, 100, 25),
    ("SKU-0317", "Velvet Roast 13", "cups", 132000, 120, 10),
    ("SKU-0318", "Frost Bar 39", "snacks", 244150, 97, 5),
    ("SKU-0319", "Velvet Pour 48", "grinders", 161600, 47, 20),
    ("SKU-0320", "Bright Leaf 57", "filters", 60590, 114, 5),
    ("SKU-0321", "Velvet Bar 25", "coffee", 66100, 9, 25),
    ("SKU-0322", "Smoky Bar 18", "syrups", 41650, 107, 5),
    ("SKU-0323", "Frost Blend 58", "kettles", 134000, 61, 5),
    ("SKU-0324", "Frost Pour 19", "kettles", 92690, 7, 10),
    ("SKU-0325", "Amber Mill 71", "cups", 181700, 34, 20),
    ("SKU-0326", "Bright Brew 20", "coffee", 112990, 107, 15),
    ("SKU-0327", "Smoky Leaf 34", "syrups", 46650, 58, 20),
    ("SKU-0328", "Nordic Leaf 66", "coffee", 88390, 61, 15),
    ("SKU-0329", "Nordic Press 97", "filters", 151150, 33, 10),
    ("SKU-0330", "Light Blend 50", "grinders", 172100, 7, 15),
    ("SKU-0331", "Dark Cup 3", "syrups", 209850, 65, 10),
    ("SKU-0332", "Velvet Roast 68", "grinders", 78050, 55, 5),
    ("SKU-0333", "Bright Brew 36", "snacks", 75900, 107, 10),
    ("SKU-0334", "Wild Brew 92", "cups", 82490, 10, 5),
    ("SKU-0335", "Golden Bar 64", "grinders", 73700, 17, 25),
    ("SKU-0336", "Frost Bar 81", "filters", 240650, 25, 5),
    ("SKU-0337", "Nordic Bar 94", "milk", 169090, 117, 5),
    ("SKU-0338", "Wild Pour 43", "grinders", 203800, 1, 20),
    ("SKU-0339", "Velvet Leaf 86", "grinders", 103600, 72, 15),
    ("SKU-0340", "Classic Leaf 90", "kettles", 237390, 109, 5),
    ("SKU-0341", "Smoky Kettle 58", "milk", 31100, 45, 10),
    ("SKU-0342", "Smoky Bar 49", "snacks", 26950, 111, 5),
    ("SKU-0343", "Amber Mill 58", "milk", 12490, 102, 25),
    ("SKU-0344", "Dark Roast 32", "tea", 93590, 23, 10),
    ("SKU-0345", "Nordic Press 33", "milk", 14200, 12, 10),
    ("SKU-0346", "Frost Scale 60", "milk", 99590, 56, 5),
    ("SKU-0347", "Smoky Blend 92", "cups", 20450, 15, 20),
    ("SKU-0348", "Velvet Scale 65", "grinders", 46900, 15, 20),
    ("SKU-0349", "Dark Kettle 76", "filters", 94800, 85, 25),
    ("SKU-0350", "Velvet Bar 51", "cups", 9490, 49, 20),
    ("SKU-0351", "Golden Scale 68", "coffee", 163900, 99, 15),
    ("SKU-0352", "Smoky Drip 31", "kettles", 180390, 102, 15),
    ("SKU-0353", "Bright Kettle 7", "kettles", 213800, 87, 15),
    ("SKU-0354", "Light Drip 85", "coffee", 151100, 67, 10),
    ("SKU-0355", "Nordic Pour 56", "filters", 208690, 2, 10),
    ("SKU-0356", "Dark Drip 51", "syrups", 21000, 4, 25),
    ("SKU-0357", "Organic Cup 80", "grinders", 224000, 79, 5),
    ("SKU-0358", "Organic Blend 67", "coffee", 179500, 5, 15),
    ("SKU-0359", "Nordic Press 45", "cups", 51200, 76, 25),
    ("SKU-0360", "Organic Blend 60", "snacks", 220500, 56, 5),
    ("SKU-0361", "Wild Leaf 38", "scales", 238350, 35, 10),
    ("SKU-0362", "Wild Press 59", "snacks", 235400, 83, 20),
    ("SKU-0363", "Light Kettle 91", "kettles", 190690, 38, 25),
    ("SKU-0364", "Velvet Mill 40", "coffee", 101150, 28, 10),
    ("SKU-0365", "Wild Kettle 50", "snacks", 164200, 118, 15),
    ("SKU-0366", "Dark Brew 42", "milk", 135250, 34, 15),
    ("SKU-0367", "Light Press 8", "coffee", 66890, 8, 25),
    ("SKU-0368", "Smoky Mill 85", "coffee", 213650, 106, 20),
    ("SKU-0369", "Smoky Bar 98", "tea", 215200, 86, 10),
    ("SKU-0370", "Bright Pour 86", "kettles", 59390, 25, 25),
    ("SKU-0371", "Golden Press 67", "tea", 196550, 100, 10),
    ("SKU-0372", "Bright Blend 1", "scales", 227190, 15, 20),
    ("SKU-0373", "Bright Scale 20", "scales", 116390, 77, 5),
    ("SKU-0374", "Bright Mill 89", "syrups", 119890, 45, 15),
    ("SKU-0375", "Smoky Drip 68", "milk", 245750, 82, 15),
    ("SKU-0376", "Classic Bar 64", "scales", 183750, 23, 25),
    ("SKU-0377", "Golden Drip 75", "filters", 37950, 41, 25),
    ("SKU-0378", "Light Pour 27", "scales", 6200, 6, 15),
    ("SKU-0379", "Golden Mill 39", "milk", 129890, 79, 20),
    ("SKU-0380", "Wild Kettle 94", "scales", 161450, 45, 5),
    ("SKU-0381", "Golden Cup 45", "syrups", 6190, 8, 25),
    ("SKU-0382", "Light Blend 53", "kettles", 207050, 83, 25),
    ("SKU-0383", "Golden Leaf 25", "scales", 201250, 56, 25),
    ("SKU-0384", "Golden Pour 89", "milk", 39600, 46, 15),
    ("SKU-0385", "Smoky Blend 40", "milk", 73800, 83, 15),
    ("SKU-0386", "Amber Pour 66", "scales", 65990, 37, 25),
    ("SKU-0387", "Light Kettle 25", "scales", 76600, 80, 25),
    ("SKU-0388", "Golden Blend 46", "snacks", 19290, 52, 5),
    ("SKU-0389", "Classic Press 91", "milk", 3550, 50, 5),
    ("SKU-0390", "Golden Roast 86", "coffee", 82400, 63, 25),
    ("SKU-0391", "Golden Press 83", "milk", 212500, 73, 10),
    ("SKU-0392", "Bright Scale 16", "cups", 66190, 97, 25),
    ("SKU-0393", "Nordic Roast 13", "tea", 71790, 62, 20),
    ("SKU-0394", "Golden Drip 8", "coffee", 238950, 18, 10),
    ("SKU-0395", "Smoky Press 22", "coffee", 111190, 12, 25),
    ("SKU-0396", "Nordic Pour 25", "syrups", 159800, 6, 10),
    ("SKU-0397", "Bright Scale 98", "coffee", 181900, 79, 10),
    ("SKU-0398", "Light Brew 6", "cups", 242300, 40, 5),
    ("SKU-0399", "Velvet Press 54", "snacks", 105150, 8, 10),
    ("SKU-0400", "Frost Drip 87", "snacks", 92550, 39, 20),
    ("SKU-0401", "Amber Mill 3", "filters", 37700, 21, 15),
    ("SKU-0402", "Bright Leaf 1", "grinders", 164190, 46, 5),
    ("SKU-0403", "Smoky Kettle 50", "kettles", 167090, 8, 5),
    ("SKU-0404", "Bright Pour 71", "filters", 160500, 59, 15),
    ("SKU-0405", "Smoky Brew 56", "coffee", 116290, 3, 15),
    ("SKU-0406", "Dark Brew 91", "cups", 39800, 34, 25),
    ("SKU-0407", "Dark Kettle 57", "syrups", 100200, 47, 15),
    ("SKU-0408", "Light Bar 52", "scales", 239700, 38, 20),
    ("SKU-0409", "Wild Brew 30", "syrups", 55590, 33, 25),
    ("SKU-0410", "Velvet Scale 48", "milk", 102750, 77, 25),
    ("SKU-0411", "Light Leaf 97", "tea", 212000, 69, 15),
    ("SKU-0412", "Amber Drip 4", "snacks", 61350, 1, 20),
    ("SKU-0413", "Amber Blend 89", "cups", 96750, 24, 5),
    ("SKU-0414", "Nordic Kettle 47", "milk", 123500, 8, 15),
    ("SKU-0415", "Nordic Brew 37", "cups", 165350, 45, 20),
    ("SKU-0416", "Velvet Cup 81", "cups", 115100, 3, 15),
    ("SKU-0417", "Frost Cup 89", "kettles", 170800, 84, 20),
    ("SKU-0418", "Light Drip 46", "tea", 76350, 14, 15),
    ("SKU-0419", "Golden Bar 29", "coffee", 167600, 77, 10),
    ("SKU-0420", "Organic Leaf 49", "coffee", 228150, 80, 10),
]


@dataclass
class Product:
    sku: str
    name: str
    category: str
    price: int
    quantity: int
    reorder_level: int
    tags: list = field(default_factory=list)

    @property
    def stock_value(self):
        return self.price * self.quantity


class InventoryError(Exception):
    pass


def load_catalog(rows=CATALOG):
    """Build products from catalog rows, keyed by SKU."""
    products = {}
    for sku, name, category, price, quantity, reorder_level in rows:
        if sku in products:
            raise InventoryError(f"duplicate SKU {sku}")
        products[sku] = Product(sku, name, category, price, quantity, reorder_level)
    return products


def coffee_products(products):
    """All products in the coffee category, sorted by name."""
    return sorted((p for p in products.values() if p.category == "coffee"), key=lambda p: p.name)


def coffee_stock_value(products):
    """Total stock value of the coffee category in öre."""
    return sum(p.stock_value for p in coffee_products(products))


def tea_products(products):
    """All products in the tea category, sorted by name."""
    return sorted((p for p in products.values() if p.category == "tea"), key=lambda p: p.name)


def tea_stock_value(products):
    """Total stock value of the tea category in öre."""
    return sum(p.stock_value for p in tea_products(products))


def cups_products(products):
    """All products in the cups category, sorted by name."""
    return sorted((p for p in products.values() if p.category == "cups"), key=lambda p: p.name)


def cups_stock_value(products):
    """Total stock value of the cups category in öre."""
    return sum(p.stock_value for p in cups_products(products))


def filters_products(products):
    """All products in the filters category, sorted by name."""
    return sorted((p for p in products.values() if p.category == "filters"), key=lambda p: p.name)


def filters_stock_value(products):
    """Total stock value of the filters category in öre."""
    return sum(p.stock_value for p in filters_products(products))


def grinders_products(products):
    """All products in the grinders category, sorted by name."""
    return sorted((p for p in products.values() if p.category == "grinders"), key=lambda p: p.name)


def grinders_stock_value(products):
    """Total stock value of the grinders category in öre."""
    return sum(p.stock_value for p in grinders_products(products))


def kettles_products(products):
    """All products in the kettles category, sorted by name."""
    return sorted((p for p in products.values() if p.category == "kettles"), key=lambda p: p.name)


def kettles_stock_value(products):
    """Total stock value of the kettles category in öre."""
    return sum(p.stock_value for p in kettles_products(products))


def scales_products(products):
    """All products in the scales category, sorted by name."""
    return sorted((p for p in products.values() if p.category == "scales"), key=lambda p: p.name)


def scales_stock_value(products):
    """Total stock value of the scales category in öre."""
    return sum(p.stock_value for p in scales_products(products))


def syrups_products(products):
    """All products in the syrups category, sorted by name."""
    return sorted((p for p in products.values() if p.category == "syrups"), key=lambda p: p.name)


def syrups_stock_value(products):
    """Total stock value of the syrups category in öre."""
    return sum(p.stock_value for p in syrups_products(products))


def milk_products(products):
    """All products in the milk category, sorted by name."""
    return sorted((p for p in products.values() if p.category == "milk"), key=lambda p: p.name)


def milk_stock_value(products):
    """Total stock value of the milk category in öre."""
    return sum(p.stock_value for p in milk_products(products))


def snacks_products(products):
    """All products in the snacks category, sorted by name."""
    return sorted((p for p in products.values() if p.category == "snacks"), key=lambda p: p.name)


def snacks_stock_value(products):
    """Total stock value of the snacks category in öre."""
    return sum(p.stock_value for p in snacks_products(products))


def find(products, sku):
    try:
        return products[sku]
    except KeyError:
        raise InventoryError(f"unknown SKU {sku}") from None


def receive(products, sku, quantity):
    """Book a delivery of `quantity` units."""
    if quantity <= 0:
        raise InventoryError("delivery quantity must be positive")
    find(products, sku).quantity += quantity


def sell(products, sku, quantity=1):
    """Book a sale; refuses to sell more than is in stock."""
    product = find(products, sku)
    if quantity <= 0:
        raise InventoryError("sale quantity must be positive")
    if quantity > product.quantity:
        raise InventoryError(f"only {product.quantity} of {sku} in stock")
    product.quantity -= quantity


def category_totals(products):
    """Stock value per category in öre."""
    totals = defaultdict(int)
    for p in products.values():
        totals[p.category] += p.stock_value
    return dict(totals)


def search(products, text):
    """Case-insensitive substring search on product names."""
    needle = text.lower()
    return sorted((p for p in products.values() if needle in p.name.lower()), key=lambda p: p.sku)


def _needs_reorder(product):
    return product.quantity < product.reorder_level


def _reorder_amount(product, cover=3):
    """Units to order so stock covers `cover` reorder levels."""
    return max(0, product.reorder_level * cover - product.quantity)


def reorder_report(products, cover=3, category=None):
    """Products to reorder as (sku, name, quantity to order), most urgent (lowest stock) first.

    A product needs reordering when its stock has fallen below its reorder level. `category` limits
    the report to one category.
    """
    due = [p for p in products.values() if _needs_reorder(p) and category in (None, p.category)]
    due.sort(key=lambda p: (p.quantity, p.sku))
    return [(p.sku, p.name, _reorder_amount(p, cover)) for p in due]


def out_of_stock(products):
    return sorted(p.sku for p in products.values() if p.quantity == 0)


def price_list(products, category=None):
    """Lines like "SKU-0001  Classic Roast 12  249,00 kr"."""
    lines = []
    for p in sorted(products.values(), key=lambda p: p.sku):
        if category and p.category != category:
            continue
        lines.append(f"{p.sku}  {p.name}  {p.price // 100},{p.price % 100:02d} kr")
    return lines
