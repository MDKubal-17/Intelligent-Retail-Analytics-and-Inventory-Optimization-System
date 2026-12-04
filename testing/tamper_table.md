| Tampering scenario | Trials | Detected by verify() | Correct entry reported | Detected by head-hash anchor | Detected by either |
|:--|--:|--:|--:|--:|--:|
| Edit quantity (hash not updated) | 500 | 100.0% | 100.0% | 0.0% | 100.0% |
| Edit reason text (hash not updated) | 500 | 100.0% | 100.0% | 0.0% | 100.0% |
| Edit product ID (hash not updated) | 500 | 100.0% | 100.0% | 0.0% | 100.0% |
| Edit entry and recompute its own hash | 500 | 100.0% | 100.0% | 0.0% | 100.0% |
| Edit LAST entry and recompute its own hash | 500 | 0.0% | - | 100.0% | 100.0% |
| Delete a middle entry | 500 | 100.0% | 100.0% | 100.0% | 100.0% |
| Delete the last entry (truncate) | 500 | 0.0% | - | 100.0% | 100.0% |
| Swap contents of two adjacent entries | 500 | 100.0% | 100.0% | 0.4% | 100.0% |
| Insert forged entry (later entries renumbered) | 500 | 100.0% | 100.0% | 100.0% | 100.0% |
| Full rewrite: edit entry and re-hash all later entries | 500 | 0.0% | - | 100.0% | 100.0% |
