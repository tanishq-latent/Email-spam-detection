import re
import nltk
import string
import pickle
from pydantic import BaseModel
from nltk.corpus import stopwords
from keras.models import load_model
from keras.utils import pad_sequences
from nltk.tokenize import word_tokenize
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from fastapi import FastAPI, HTTPException
from contextlib import asynccontextmanager


ml = {}

@asynccontextmanager
async def lifespan(app:FastAPI):

    nltk.download("stopwords", quiet=True)
    nltk.download("punkt_tab", quiet=True)

    ml["model"] = load_model("gru_model.keras")

    with open("tokenizer.pkl", "rb") as f:
        ml["tokenizer"] = pickle.load(f)

    with open("config.pkl", "rb") as f:
        ml["config"] = pickle.load(f)

    with open("label_mapping.pkl", "rb") as f:
        ml["labels"] = pickle.load(f)

    ml["stopwords"] = set(stopwords.words("english"))
    print("MODEL LOADED")

    yield

    ml.clear()
    print("MODEL UNLOADED")

app = FastAPI(lifespan=lifespan)

class Email(BaseModel):
    text : str

# text = "Hey! You can WIN a FREE iPhone, click http://spam.com now"

def clean_text(text):
    text = text.lower()
    text = text.translate (str.maketrans('', '', string.punctuation))
    words = word_tokenize(text) 
    text = [i for i in words if i not in ml["stopwords"]]#["hey", "win", "free", "iphone", "click", "httpspamcom"]
    text = " ".join(text)
    text = re.sub(r"http\S+", "", text)
    return text

@app.post("/predict")
def predict(email : Email):
    cleaned = clean_text(email.text)
    sequence = ml["tokenizer"].texts_to_sequences([cleaned])

    if not sequence[0]:
        raise HTTPException(status_code=400, detail="No known words in this email")

    padded = pad_sequences(sequence, maxlen=ml["config"]["max_length"], padding="post")
    probability = float(ml["model"](padded, training=False)[0][0])
    label = ml["labels"][int(probability > 0.5)]

    return {"label": label, "Spam_probability": round(probability, 2)}



app.mount("/static",StaticFiles(directory="static"), name="static")

@app.get("/")
def home():
    return FileResponse("static/index.html")